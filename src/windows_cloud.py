"""Windows-only local Cloud storage. Never fall back to plaintext or inherited ACLs."""
import ctypes as c
from ctypes import wintypes as w
from contextlib import contextmanager
import msvcrt
import os
import stat


class SecurityAttributes(c.Structure):
    _fields_ = [('size', w.DWORD), ('descriptor', c.c_void_p), ('inherit', w.BOOL)]


class Blob(c.Structure):
    _fields_ = [('size', w.DWORD), ('data', c.c_void_p)]


def api(library, name, result, *args):
    fn = getattr(library, name)
    fn.argtypes, fn.restype = args, result
    return fn


ptr, word = c.c_void_p, w.DWORD
kernel = c.WinDLL('kernel32', use_last_error=True)
security = c.WinDLL('advapi32', use_last_error=True)
crypto = c.WinDLL('crypt32', use_last_error=True)
free = api(kernel, 'LocalFree', ptr, ptr)
close = api(kernel, 'CloseHandle', w.BOOL, w.HANDLE)
create = api(kernel, 'CreateFileW', w.HANDLE, w.LPCWSTR, word, word, ptr, word, word, w.HANDLE)
file_info = api(kernel, 'GetFileInformationByHandleEx', w.BOOL, w.HANDLE, c.c_int, ptr, word)
token_info = api(security, 'GetTokenInformation', w.BOOL, w.HANDLE, c.c_int, ptr, word, ptr)
sid_text = api(security, 'ConvertSidToStringSidW', w.BOOL, ptr, ptr)
make_sd = api(security, 'ConvertStringSecurityDescriptorToSecurityDescriptorW', w.BOOL, w.LPCWSTR, word, ptr, ptr)
get_sd = api(security, 'GetSecurityInfo', word, w.HANDLE, c.c_int, word, ptr, ptr, ptr, ptr, ptr)
equal_sid = api(security, 'EqualSid', w.BOOL, ptr, ptr)
get_ace = api(security, 'GetAce', w.BOOL, ptr, word, ptr)


def check(ok):
    if not ok:
        raise c.WinError(c.get_last_error())


def profile_bytes(data, *, decrypt=False):
    # User-scoped DPAPI (not CRYPTPROTECT_LOCAL_MACHINE); no interactive UI.
    operation = 'CryptUnprotectData' if decrypt else 'CryptProtectData'
    transform = api(crypto, operation, w.BOOL, ptr, ptr, ptr, ptr, ptr, word, ptr)
    buffer = c.create_string_buffer(data)
    source, result = Blob(len(data), c.addressof(buffer)), Blob()
    try:
        check(transform(c.byref(source), None, None, None, None, 1, c.byref(result)))
        return c.string_at(result.data, result.size)
    finally:
        c.memset(buffer, 0, len(data))
        if result.data:
            c.memset(result.data, 0, result.size)
            free(result.data)


@contextmanager
def private_security():
    # GetCurrentProcessToken pseudo-handle, TokenUser. Keep the buffer alive
    # while the caller compares the SID of the opened object, not its path.
    size = word()
    token_info(-4, 1, None, 0, c.byref(size))
    check(size.value)
    token = c.create_string_buffer(size.value)
    check(token_info(-4, 1, token, size, c.byref(size)))
    sid = ptr.from_buffer(token).value
    text, descriptor = ptr(), ptr()
    check(sid_text(sid, c.byref(text)))
    try:
        user = c.wstring_at(text)
        check(make_sd(f'O:{user}D:P(A;;FA;;;{user})', 1, c.byref(descriptor), None))
        yield sid, SecurityAttributes(c.sizeof(SecurityAttributes), descriptor, False)
    finally:
        free(text)
        free(descriptor)


def require_private(handle, sid):
    owner, acl, descriptor, ace = ptr(), ptr(), ptr(), ptr()
    error = get_sd(handle, 1, 0x05, c.byref(owner), None, c.byref(acl), None, c.byref(descriptor))
    if error:
        raise c.WinError(error)
    try:
        # Exactly one ACCESS_ALLOWED_ACE, to this user. No inherited grants.
        if (not owner.value or not equal_sid(owner, sid) or not acl.value
                or c.c_ushort.from_address(acl.value + 4).value != 1
                or not get_ace(acl, 0, c.byref(ace))
                or c.c_ushort.from_address(ace.value).value != 0
                or not equal_sid(ace.value + 8, sid)):
            raise ValueError('Expected a private Cloud file')
    finally:
        free(descriptor)


def open_file(path, *, private=False, new=False, lock=False):
    # OPEN_REPARSE_POINT prevents following a final link. A zero sharing mode
    # gives the lock process lifetime, including on an unclean exit.
    with private_security() as (sid, attributes):
        access = 0xc0000000 if new or lock else 0x80000000
        disposition = 1 if new else 4 if lock else 3  # CREATE_NEW / OPEN_ALWAYS / OPEN_EXISTING
        handle = create(str(path), access, 0 if new or lock else 5, c.byref(attributes) if new or lock else None,
                        disposition, 0x00200000, None)
        if handle == ptr(-1).value:
            error = c.get_last_error()
            if lock and error == 32:  # ERROR_SHARING_VIOLATION
                raise BlockingIOError('job_busy')
            raise c.WinError(error)
        try:
            info = (word * 2)()
            check(file_info(handle, 9, info, c.sizeof(info)))  # FileAttributeTagInfo
            if info[0] & (stat.FILE_ATTRIBUTE_REPARSE_POINT | stat.FILE_ATTRIBUTE_DIRECTORY):
                raise ValueError('Expected a regular Cloud file')
            if private or new or lock:
                require_private(handle, sid)
            return msvcrt.open_osfhandle(handle, os.O_BINARY | (os.O_RDWR if new or lock else os.O_RDONLY))
        except BaseException:
            close(handle)
            if new:  # CREATE_NEW succeeded, but ownership checks or fd conversion failed.
                path.unlink(missing_ok=True)
            raise
