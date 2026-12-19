"""Host-only Cloud file operations. The remote VM is always Linux."""
import importlib.util
import os
from pathlib import Path
import secrets
import stat
import tempfile

WINDOWS = os.name == 'nt'
if WINDOWS:
    spec = importlib.util.spec_from_file_location('windows_cloud', Path(__file__).with_name('windows_cloud.py'))
    native = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(native)


def linked(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def check_directory(directory):
    if linked(directory) or (WINDOWS and any(linked(parent) for parent in directory.absolute().parents)):
        raise ValueError('Unexpected link in Cloud state path')


def read_file(file, *, private=False):
    file = Path(file)
    if WINDOWS:
        check_directory(file.parent)
        fd = native.open_file(file, private=private)
    else:
        fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    stream = os.fdopen(fd, 'rb')
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise ValueError('Expected a regular file')
        if private and not WINDOWS and (info.st_uid != os.getuid() or info.st_mode & 0o077):
            raise ValueError('Use an owner-only runner configuration')
        return stream
    except BaseException:
        stream.close()
        raise


def atomic_write(file, data):
    check_directory(file.parent)
    if WINDOWS:
        temporary = file.parent/('.cloud-' + secrets.token_hex(16))
        fd = native.open_file(temporary, new=True)
    else:
        fd, name = tempfile.mkstemp(dir=file.parent, prefix='.cloud-')
        temporary = Path(name)
    try:
        with os.fdopen(fd, 'wb') as stream:
            if not WINDOWS:
                os.fchmod(fd, 0o600)
            stream.write(data)
            stream.flush()
            os.fsync(fd)
        # Windows cannot replace an open tempfile or open a directory for fsync.
        os.replace(temporary, file)
        if not WINDOWS:
            directory = os.open(file.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
    finally:
        temporary.unlink(missing_ok=True)


def job_lock(file):
    check_directory(file.parent)
    if WINDOWS:
        return os.fdopen(native.open_file(file, lock=True), 'r+b')
    import fcntl
    stream = os.fdopen(os.open(file, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600), 'r+b')
    try:
        fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return stream
    except BaseException:
        stream.close()
        raise
