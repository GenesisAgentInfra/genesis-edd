"""Local helper for model-access.js. The key and its expiry share one OS item."""
import ctypes as ct
import fcntl
import getpass
import os
import re
import stat
import subprocess
import sys
import time
import warnings

DURATION = {'1h': 3600, '24h': 86400, 'forever': 0}
KEY = re.compile(rb'[!-~]{1,318}')  # The hosted runner's sealed input limit.


def pipe(fd):
    mode = os.fstat(fd).st_mode
    return stat.S_ISFIFO(mode) or stat.S_ISSOCK(mode)


def prompt(provider, mode):
    if mode == 'stdin' and pipe(0):
        key = sys.stdin.buffer.read(321)
        if key.endswith(b'\n'):
            key = key[:-2] if key.endswith(b'\r\n') else key[:-1]
    elif mode == 'tty' and os.isatty(0):
        with warnings.catch_warnings():
            # getpass can otherwise fall back to an echoing prompt.
            warnings.simplefilter('error', getpass.GetPassWarning)
            key = getpass.getpass(f'{provider} model key (hidden): ').encode('ascii')
    else:
        raise ValueError()
    if not KEY.fullmatch(key):
        raise ValueError()
    return key


def secret_service(action, project, provider, value=None):
    command = {'get': 'lookup', 'put': 'store', 'delete': 'clear'}[action]
    args = ['/usr/bin/secret-tool', command]
    if action == 'put':
        args.append('--label=Genesis EDD model key')
    args.extend(['application', 'genesis-edd', 'project', project, 'provider', provider])
    result = subprocess.run(args, input=value or b'', capture_output=True, timeout=30)
    if result.returncode == 1 and not result.stderr and action in ('get', 'delete'):
        return None  # No match.
    if result.returncode != 0:
        raise RuntimeError()
    if action == 'get':
        return result.stdout.removesuffix(b'\n')


def mac_keychain(action, project, provider, value=None):
    # Use the default local Keychain directly. The security command's write
    # interface would expose the password in the process argument list.
    security = ct.CDLL('/System/Library/Frameworks/Security.framework/Security')
    core = ct.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    keychain, item, data = ct.c_void_p(), ct.c_void_p(), ct.c_void_p()
    length = ct.c_uint32()
    service = b'Genesis EDD model key'
    account = f'{project}/{provider}'.encode('ascii')

    def check(status):
        if status != 0:
            raise RuntimeError()

    check(security.SecKeychainCopyDefault(ct.byref(keychain)))
    try:
        identity = (keychain, len(service), service, len(account), account)
        output = (ct.byref(length), ct.byref(data)) if action == 'get' else (None, None)
        found = security.SecKeychainFindGenericPassword(*identity, *output, ct.byref(item))
        if found == -25300:  # errSecItemNotFound
            if action == 'put':
                check(security.SecKeychainAddGenericPassword(*identity, len(value), value, None))
            return None
        check(found)
        if action == 'get':
            if not data or not 0 < length.value <= 512:
                raise RuntimeError()
            return ct.string_at(data, length.value)
        if action == 'put':
            check(security.SecKeychainItemModifyAttributesAndData(item, None, len(value), value))
        else:
            check(security.SecKeychainItemDelete(item))
    finally:
        if data:
            security.SecKeychainItemFreeContent(None, data)
        if item:
            core.CFRelease(item)
        core.CFRelease(keychain)


def access(store, action, project, provider, ttl, mode):
    if not re.fullmatch('[0-9a-f]{64}', project) or provider not in ('openai', 'anthropic'):
        raise ValueError()
    if action == 'forget':
        store('delete', project, provider)
        return b'forgotten'
    if action == 'set':
        duration = DURATION[ttl]
        key = prompt(provider, mode)
        expires = int(time.time()) + duration if duration else 0
        # This single opaque value is only ever stored in the system keychain.
        record = f'v1 {ttl} {expires} '.encode('ascii') + key
        store('put', project, provider, record)
    elif action in ('read', 'status'):
        record = store('get', project, provider)
        if record is None:
            if action == 'read':
                raise RuntimeError()
            return b'missing'
        version, saved, timestamp, key = record.split(b' ', 3)
        ttl = saved.decode('ascii')
        if version != b'v1' or not KEY.fullmatch(key) or not re.fullmatch(rb'0|[1-9][0-9]{0,11}', timestamp):
            raise RuntimeError()
        expires = int(timestamp)
        duration = DURATION[ttl]
        now = time.time()
        if bool(expires) != bool(duration) or expires > now + duration:
            raise RuntimeError()
        if expires and expires <= now:
            cleanup = b'expired'
            try:
                store('delete', project, provider)
            except Exception:
                cleanup = b'expired_pending'
            if action == 'read':
                raise RuntimeError()
            return cleanup
        if action == 'read':
            return key
    else:
        raise ValueError()
    return f'saved {ttl} {expires}'.encode('ascii')


if __name__ == '__main__':
    try:
        if not pipe(1):
            raise RuntimeError()
        backend = {'darwin': mac_keychain, 'linux': secret_service}[sys.platform]
        # Serialize the read and lazy deletion against concurrent replacements
        # from this installation. Take the lock only after any input prompt.
        with open(__file__, 'rb') as lock:
            def store(*args):
                fcntl.flock(lock, fcntl.LOCK_EX)
                return backend(*args)

            sys.stdout.buffer.write(access(store, *sys.argv[1:]))
    except (ValueError, EOFError, KeyboardInterrupt, getpass.GetPassWarning):
        sys.exit(2)
    except Exception:
        sys.exit(1)
