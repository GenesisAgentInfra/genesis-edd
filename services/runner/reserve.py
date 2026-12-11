"""Operator-only stdin intake for an unused temporary Stripe sandbox.

A reservation is bound to the SHA-256 digest of a single runner ticket. No
provisioning endpoint, archive, VM, or client response handles the credential.
"""
import json
import os
import re
import stat
import sys
import time
from datetime import date, datetime, timezone
from pathlib import Path

BASE = Path.home() / '.edd-reservations'


def location(owner):
    if not isinstance(owner,str) or not re.fullmatch('[a-f0-9]{64}',owner):
        raise ValueError('Invalid ticket digest')
    return BASE / ('stripe-'+owner)


def check(data):
    if not isinstance(data,dict) or set(data) != {'key','expires'}:
        raise ValueError('Expected temporary Stripe credential')
    if not isinstance(data['key'],str) or not re.fullmatch(r'rkcs_test_[A-Za-z0-9]{16,256}',data['key']):
        raise ValueError('Only temporary Stripe sandbox credentials are accepted')
    expiry = date.fromisoformat(data['expires'])
    if not 1 <= (expiry-datetime.now(timezone.utc).date()).days <= 7:
        raise ValueError('Expected an unexpired seven-day sandbox')
    return data['key'],data['expires']


def reserve(owner, data):
    target = location(owner)
    check(data)
    BASE.mkdir(mode=0o700,exist_ok=True)
    info = BASE.lstat()
    if info.st_uid!=os.getuid() or not stat.S_ISDIR(info.st_mode) or info.st_mode&0o077:
        raise ValueError('Expected a private reservations directory')
    # Publish the complete record atomically. Never overwrite another job.
    import tempfile
    with tempfile.NamedTemporaryFile(dir=BASE,mode='w') as pending:
        json.dump(data,pending)
        pending.flush()
        os.link(pending.name,target)


def consume(owner):
    if not owner:
        return None
    target = location(owner)
    try:
        fd = os.open(target,os.O_RDONLY | os.O_NOFOLLOW)
    except FileNotFoundError:
        return None
    with os.fdopen(fd) as f:
        # Only the process which unlinks the single-use file can use it.
        target.unlink()
        info = os.fstat(f.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_uid!=os.getuid() or info.st_mode&0o077
                or info.st_size>1024 or time.time()-info.st_mtime>600):
            raise ValueError('Invalid or stale sandbox reservation')
        return check(json.load(f))


def purge_expired():
    if not BASE.is_dir() or BASE.is_symlink():
        return
    for path in BASE.glob('stripe-*'):
        try:
            if re.fullmatch('stripe-[a-f0-9]{64}',path.name) and time.time()-path.lstat().st_mtime>600:
                path.unlink()
        except FileNotFoundError:
            pass


if __name__ == '__main__':
    if sys.stdin.isatty():
        sys.exit('Supply a private reservation on stdin')
    try:
        payload = json.loads(sys.stdin.buffer.readline(2048))
        reserve(payload.pop('owner'),payload)
    except Exception:
        sys.exit('Reservation rejected')
    print('reserved')
