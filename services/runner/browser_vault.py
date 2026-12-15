"""Private, single-host storage for immutable browser test snapshots.

Only the trusted browser service may hold this key or redeem leases. Supply the
authenticated owner's identifier from the control plane and validate allowed
origins and snapshot contents there. Never mount this directory in a job VM.
Each redemption starts a fresh browser context. The service must separately
close already-running contexts on revocation. Call cleanup periodically.
"""
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import stat
import time
from contextlib import closing, contextmanager
from pathlib import Path

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MAX_PROFILE_BYTES = 4 << 20
MAX_PROFILE_SECONDS = 86400
MAX_LEASE_SECONDS = 120


class VaultError(ValueError):
    """A sanitized failure. Never include identifiers or profile contents."""


def _owner(value):
    if type(value) not in (str, bytes) or not 1 <= len(value) <= 512 or not value.strip():
        raise VaultError('Invalid owner')
    try:
        raw = b's:' + value.encode() if isinstance(value, str) else b'b:' + value
    except UnicodeError:
        raise VaultError('Invalid owner') from None
    return hashlib.sha256(raw).hexdigest()


def _origin(value):
    # Canonical HTTPS DNS origins only. Avoid browser/parser disagreements
    # about Unicode, numeric addresses, userinfo, escaped hosts and paths.
    match = isinstance(value, str) and re.fullmatch(
        r'https://([a-z0-9.-]{1,253})(?::([1-9][0-9]{0,4}))?', value)
    if not match:
        raise VaultError('Invalid HTTPS origin')
    host, port = match.groups()
    names = host.split('.')
    if (len(names) < 2 or not names[-1][0:1].isalpha()
            or not all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', name) for name in names)
            or port and (int(port) > 65535 or port == '443')):
        raise VaultError('Invalid HTTPS origin')
    return value


def _handle(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]{43}', value):
        raise VaultError('Invalid browser handle')
    return hashlib.sha256(value.encode()).hexdigest()


def _ttl(value, limit):
    if type(value) is not int or not 1 <= value <= limit:
        raise VaultError('Invalid lifetime')
    return value


class BrowserVault:
    def __init__(self, directory: Path, key: bytes, *, clock=time.time):
        if type(key) is not bytes or len(key) != 32:
            raise VaultError('Expected a 32-byte vault key')
        self._cipher = AESGCM(key)
        self._index_key = hmac.digest(key, b'browser-profile-index-v1', 'sha256')
        self._clock = clock
        self._path = Path(directory).absolute() / 'browser.sqlite3'
        if '..' in self._path.parts:
            raise VaultError('Invalid vault path')
        with self._transaction(create=True) as db:
            db.execute('''CREATE TABLE IF NOT EXISTS profiles (
                id TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL,
                site BLOB NOT NULL, snapshot BLOB NOT NULL)''')
            db.execute('''CREATE TABLE IF NOT EXISTS leases (
                id TEXT PRIMARY KEY, profile TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
                expires INTEGER NOT NULL, proof BLOB NOT NULL)''')
            db.execute('CREATE INDEX IF NOT EXISTS by_profile ON leases(profile)')
            db.execute('''CREATE TABLE IF NOT EXISTS active_profiles (
                scope BLOB PRIMARY KEY, profile TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
                token BLOB NOT NULL)''')

    @contextmanager
    def _transaction(self, create=False):
        # Fixed private paths only. No handles or caller identities in filenames.
        try:
            directory = self._path.parent
            if create:
                directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            info = directory.lstat()
            if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise VaultError('Expected a private vault directory')
            if create:
                try:
                    os.close(os.open(self._path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
                except FileExistsError:
                    pass
            info = self._path.lstat()
            if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                    or info.st_uid != os.getuid() or info.st_mode & 0o077):
                raise VaultError('Expected a private vault file')
            with closing(sqlite3.connect(self._path.as_uri() + '?mode=rw', uri=True)) as db, db:
                db.execute('PRAGMA foreign_keys = ON')
                db.execute('PRAGMA secure_delete = ON')
                # Serialize redemption, expiration and revocation across processes.
                # The connection commits before any plaintext leaves consume().
                db.execute('BEGIN IMMEDIATE')
                yield db
        except (OSError, sqlite3.Error):
            raise VaultError('Vault storage unavailable') from None

    def _seal(self, data, *scope):
        nonce = secrets.token_bytes(12)
        return nonce + self._cipher.encrypt(nonce, data, json.dumps(scope).encode())

    def _open(self, blob, *scope):
        if not isinstance(blob, bytes) or len(blob) < 28:
            raise VaultError('Browser session unavailable')
        try:
            return self._cipher.decrypt(blob[:12], blob[12:], json.dumps(scope).encode())
        except (InvalidTag, TypeError, ValueError):
            raise VaultError('Browser session unavailable') from None

    def put(self, owner, origin, profile: bytes, ttl_seconds=3600) -> str:
        owner, origin = _owner(owner), _origin(origin)
        if type(profile) is not bytes or not 1 <= len(profile) <= MAX_PROFILE_BYTES:
            raise VaultError('Invalid browser snapshot')
        token = secrets.token_urlsafe(32)
        handle = _handle(token)
        with self._transaction() as db:
            expires = int(self._clock()) + _ttl(ttl_seconds, MAX_PROFILE_SECONDS)
            # Separate authenticated metadata lets status/acquire avoid opening snapshots.
            site = self._seal(origin.encode(), 'origin', handle, owner, expires)
            snapshot = self._seal(profile, 'profile', handle, owner, origin, expires)
            db.execute('INSERT INTO profiles VALUES (?,?,?,?,?)', (handle, owner, expires, site, snapshot))
        return token

    def _metadata(self, db, owner, handle, now):
        row = db.execute('SELECT expires, site FROM profiles WHERE id=? AND owner=? AND expires>?',
                         (handle, owner, now)).fetchone()
        if row:
            expires, site = row
            return self._open(site, 'origin', handle, owner, expires).decode('ascii'), expires

    def _active(self, db, owner, origin):
        scope = hmac.digest(self._index_key, json.dumps([owner, origin]).encode(), 'sha256')
        row = db.execute('SELECT profile, token FROM active_profiles WHERE scope=?', (scope,)).fetchone()
        if not row:
            return scope, None
        handle, sealed = row
        token = self._open(sealed, 'active', owner, origin, handle).decode('ascii')
        if _handle(token) != handle:
            raise VaultError('Browser session unavailable')
        return scope, token

    def activate(self, owner, origin, profile_id):
        """Publish only after verified sign-in and successful owner desktop teardown.

        A put alone is never discoverable. Replace the pointer and retire the old
        snapshot and its leases in one transaction. Never scan for a fallback.
        """
        owner, origin, handle = _owner(owner), _origin(origin), _handle(profile_id)
        with self._transaction() as db:
            details = self._metadata(db, owner, handle, int(self._clock()))
            if not details or details[0] != origin:
                raise VaultError('Browser session unavailable')
            scope, current = self._active(db, owner, origin)
            if current != profile_id:
                if current:
                    db.execute('DELETE FROM profiles WHERE id=? AND owner=?', (_handle(current), owner))
                sealed = self._seal(profile_id.encode(), 'active', owner, origin, handle)
                db.execute('INSERT INTO active_profiles VALUES (?,?,?)', (scope, handle, sealed))
            return dict(origin=origin, expires_at=details[1])

    def current(self, owner, origin):
        """Trusted host only. Return the explicitly activated handle, if still valid."""
        owner, origin = _owner(owner), _origin(origin)
        with self._transaction() as db:
            _, token = self._active(db, owner, origin)
            if token:
                details = self._metadata(db, owner, _handle(token), int(self._clock()))
                if details and details[0] == origin:
                    return token

    def revoke_current(self, owner, origin):
        owner, origin = _owner(owner), _origin(origin)
        with self._transaction() as db:
            _, token = self._active(db, owner, origin)
            if not token:
                return False
            return db.execute('DELETE FROM profiles WHERE id=? AND owner=?', (_handle(token), owner)).rowcount == 1

    def status(self, owner, profile_id):
        owner, handle = _owner(owner), _handle(profile_id)
        with self._transaction() as db:
            now = int(self._clock())
            details = self._metadata(db, owner, handle, now)
            if not details:
                return None
            origin, expires = details
            count, = db.execute('SELECT count(*) FROM leases WHERE profile=? AND expires>?',
                                (handle, now)).fetchone()
            return dict(origin=origin, expires_at=expires, active_leases=count)

    def acquire(self, owner, profile_id, origin, ttl_seconds=60) -> str:
        owner, handle, origin = _owner(owner), _handle(profile_id), _origin(origin)
        ttl = _ttl(ttl_seconds, MAX_LEASE_SECONDS)
        token = secrets.token_urlsafe(32)
        lease = _handle(token)
        with self._transaction() as db:
            now = int(self._clock())
            details = self._metadata(db, owner, handle, now)
            if not details or details[0] != origin:
                raise VaultError('Browser session unavailable')
            expires = min(details[1], now + ttl)
            proof = self._seal(b'', 'lease', lease, handle, owner, origin, expires)
            db.execute('INSERT INTO leases VALUES (?,?,?,?)', (lease, handle, expires, proof))
        return token

    def consume(self, owner, lease_id, origin) -> bytes:
        owner, lease, origin = _owner(owner), _handle(lease_id), _origin(origin)
        with self._transaction() as db:
            now = int(self._clock())
            row = db.execute('''SELECT p.id, p.expires, p.snapshot, l.expires, l.proof
                                FROM leases l JOIN profiles p ON p.id=l.profile
                                WHERE l.id=? AND p.owner=? AND p.expires>? AND l.expires>?''',
                             (lease, owner, now, now)).fetchone()
            if not row:
                raise VaultError('Browser session unavailable')
            handle, expires, snapshot, until, proof = row
            self._open(proof, 'lease', lease, handle, owner, origin, until)
            result = self._open(snapshot, 'profile', handle, owner, origin, expires)
            db.execute('DELETE FROM leases WHERE id=?', (lease,))
        return result

    def revoke(self, owner, profile_id) -> bool:
        owner, handle = _owner(owner), _handle(profile_id)
        with self._transaction() as db:
            return db.execute('DELETE FROM profiles WHERE id=? AND owner=?', (handle, owner)).rowcount == 1

    def cleanup(self) -> int:
        """Delete all expired records, including outstanding leases. Return a row count."""
        with self._transaction() as db:
            now = int(self._clock())
            db.execute('DELETE FROM leases WHERE expires<=?', (now,))
            db.execute('DELETE FROM profiles WHERE expires<=?', (now,))
            return db.total_changes
