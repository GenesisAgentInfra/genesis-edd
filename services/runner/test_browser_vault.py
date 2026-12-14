"""Offline vault checks. Run with python -B test_browser_vault.py."""
import secrets
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from threading import Barrier
from unittest.mock import patch

from browser_vault import (
    BrowserVault, MAX_LEASE_SECONDS, MAX_PROFILE_BYTES, MAX_PROFILE_SECONDS, VaultError,
)

ORIGIN = 'https://app.example.test'
OTHER = 'https://app.example.test:8443'
OWNER = b'synthetic-owner'


class BrowserVaultTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name) / 'vault'
        self.storage = self.directory / 'browser.sqlite3'
        self.now = 1000
        self.key = secrets.token_bytes(32)
        self.payload = secrets.token_bytes(256)
        self.vault = self.reopen()

    def reopen(self):
        return BrowserVault(self.directory, self.key, clock=lambda: self.now)

    def test_encrypted_records_and_metadata_after_reopen(self):
        handle = self.vault.put(OWNER, ORIGIN, self.payload)
        self.vault.activate(OWNER, ORIGIN, handle)
        lease = self.vault.acquire(OWNER, handle, ORIGIN)
        self.assertEqual(self.directory.stat().st_mode & 0o777, 0o700)
        self.assertEqual(self.storage.stat().st_mode & 0o777, 0o600)
        for file in self.directory.iterdir():
            data = file.read_bytes()
            for private in (self.key, OWNER, self.payload, ORIGIN.encode(), handle.encode(), lease.encode()):
                self.assertFalse(private in data)
        vault = self.reopen()
        self.assertEqual(vault.current(OWNER, ORIGIN), handle)
        self.assertEqual(vault.status(OWNER, handle), dict(origin=ORIGIN, expires_at=4600, active_leases=1))
        self.assertTrue(vault.consume(OWNER, lease, ORIGIN) == self.payload)
        self.assertEqual(vault.status(OWNER, handle)['active_leases'], 0)
        with self.assertRaises(VaultError):
            self.reopen().consume(OWNER, lease, ORIGIN)

    def test_only_published_profile_survives_restart_and_no_fallback(self):
        first = self.vault.put(OWNER, ORIGIN, self.payload)
        self.assertIsNone(self.reopen().current(OWNER, ORIGIN))
        for owner, site in [(OWNER, OTHER), (OWNER.decode(), ORIGIN)]:
            with self.assertRaises(VaultError):
                self.vault.activate(owner, site, first)
        self.assertEqual(self.vault.activate(OWNER, ORIGIN, first), dict(origin=ORIGIN, expires_at=4600))
        lease = self.vault.acquire(OWNER, first, ORIGIN)
        second = self.vault.put(OWNER, ORIGIN, self.payload, ttl_seconds=2)
        self.assertEqual(self.reopen().current(OWNER, ORIGIN), first)
        self.vault.activate(OWNER, ORIGIN, second)
        self.assertIsNone(self.reopen().status(OWNER, first))
        with self.assertRaises(VaultError):
            self.vault.consume(OWNER, lease, ORIGIN)
        self.vault.put(OWNER, ORIGIN, self.payload)
        self.now += 2
        self.assertIsNone(self.reopen().current(OWNER, ORIGIN))
        self.vault.cleanup()
        self.assertIsNone(self.reopen().current(OWNER, ORIGIN))

    def test_atomic_replacement_and_scoped_revocation(self):
        first = self.vault.put(OWNER, ORIGIN, self.payload)
        other = self.vault.put(OWNER, OTHER, self.payload)
        self.vault.activate(OWNER, ORIGIN, first)
        self.vault.activate(OWNER, OTHER, other)
        pending = self.vault.put(OWNER, ORIGIN, self.payload)
        with patch.object(self.vault, '_seal', side_effect=VaultError('failed')), self.assertRaises(VaultError):
            self.vault.activate(OWNER, ORIGIN, pending)
        self.assertEqual(self.reopen().current(OWNER, ORIGIN), first)
        self.assertFalse(self.vault.revoke_current('another', ORIGIN))
        self.assertTrue(self.vault.revoke_current(OWNER, ORIGIN))
        self.assertIsNone(self.reopen().current(OWNER, ORIGIN))
        self.assertEqual(self.reopen().current(OWNER, OTHER), other)
        self.assertTrue(self.vault.revoke(OWNER, other))
        self.assertIsNone(self.reopen().current(OWNER, OTHER))

    def test_tampered_registry_rejected(self):
        handle = self.vault.put(OWNER, ORIGIN, self.payload)
        self.vault.activate(OWNER, ORIGIN, handle)
        with closing(sqlite3.connect(self.storage)) as db, db:
            db.execute('UPDATE active_profiles SET token=zeroblob(48)')
        with self.assertRaises(VaultError):
            self.reopen().current(OWNER, ORIGIN)

    def test_owner_and_origin_binding_including_nondefault_port(self):
        handle = self.vault.put(OWNER, OTHER, self.payload)
        lease = self.vault.acquire(OWNER, handle, OTHER)
        for owner in ('another', OWNER.decode()):
            self.assertIsNone(self.vault.status(owner, handle))
            self.assertFalse(self.vault.revoke(owner, handle))
            with self.assertRaises(VaultError):
                self.vault.acquire(owner, handle, OTHER)
            with self.assertRaises(VaultError):
                self.vault.consume(owner, lease, OTHER)
        for origin in (ORIGIN, 'https://sub.app.example.test:8443'):
            with self.assertRaises(VaultError):
                self.vault.acquire(OWNER, handle, origin)
            with self.assertRaises(VaultError):
                self.vault.consume(OWNER, lease, origin)
        self.assertTrue(self.vault.consume(OWNER, lease, OTHER) == self.payload)

    def test_independent_copies_and_scoped_revocation(self):
        handle = self.vault.put(OWNER, ORIGIN, self.payload)
        other = self.vault.put(OWNER, ORIGIN, self.payload)
        leases = [self.vault.acquire(OWNER, handle, ORIGIN) for _ in range(4)]
        separate = self.vault.acquire(OWNER, other, ORIGIN)
        self.assertEqual(len(set(leases)), 4)
        first = self.vault.consume(OWNER, leases[0], ORIGIN)
        second = self.vault.consume(OWNER, leases[1], ORIGIN)
        self.assertTrue(first == second == self.payload and first is not second)
        self.assertTrue(self.reopen().revoke(OWNER, handle))
        self.assertFalse(self.vault.revoke(OWNER, handle))
        self.assertIsNone(self.vault.status(OWNER, handle))
        with self.assertRaises(VaultError):
            self.vault.acquire(OWNER, handle, ORIGIN)
        for lease in leases[2:]:
            with self.assertRaises(VaultError):
                self.vault.consume(OWNER, lease, ORIGIN)
        self.assertTrue(self.vault.consume(OWNER, separate, ORIGIN) == self.payload)
        with closing(sqlite3.connect(self.storage)) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM leases').fetchone(), (0,))

    def test_lease_expiry_and_profile_deadline(self):
        handle = self.vault.put('alice', ORIGIN, self.payload, ttl_seconds=5)
        short = self.vault.acquire('alice', handle, ORIGIN, ttl_seconds=2)
        self.now += 2
        with self.assertRaises(VaultError):
            self.vault.consume('alice', short, ORIGIN)
        self.assertEqual(self.vault.status('alice', handle)['active_leases'], 0)
        self.assertEqual(self.vault.cleanup(), 1)
        longer = self.vault.acquire('alice', handle, ORIGIN, ttl_seconds=60)
        self.now += 3
        self.assertIsNone(self.vault.status('alice', handle))
        with self.assertRaises(VaultError):
            self.vault.consume('alice', longer, ORIGIN)
        with self.assertRaises(VaultError):
            self.vault.acquire('alice', handle, ORIGIN)
        self.assertEqual(self.vault.cleanup(), 2)
        self.assertEqual(self.vault.cleanup(), 0)

    def test_single_redemption_across_competing_connections(self):
        handle = self.vault.put(OWNER, ORIGIN, self.payload)
        lease = self.vault.acquire(OWNER, handle, ORIGIN)
        start = Barrier(8, timeout=10)

        def redeem(_):
            vault = self.reopen()
            start.wait()
            try:
                return vault.consume(OWNER, lease, ORIGIN) == self.payload
            except VaultError as exc:
                self.assertEqual(str(exc), 'Browser session unavailable')
                return False

        with ThreadPoolExecutor(max_workers=8) as pool:
            self.assertEqual(sum(pool.map(redeem, range(8))), 1)

    def test_reject_unsupported_origins(self):
        for origin in (None, '', 'http://app.example.test', 'https://APP.example.test',
                       'https://app.example.test.', 'https://a..test', 'https://-bad.example',
                       'https://name@app.example.test', 'https://127.0.0.1', 'https://localhost',
                       'https://app.%65xample.test', 'https://é.example', 'https://a\\b.test',
                       ORIGIN + '/', ORIGIN + '/path', ORIGIN + '?q', ORIGIN + '#part',
                       ORIGIN + ':443', ORIGIN + ':0', ORIGIN + ':65536', ORIGIN + '\n'):
            with self.assertRaises(VaultError):
                self.vault.put(OWNER, origin, self.payload)

    def test_invalid_inputs_and_lifetime_limits(self):
        for key in (None, b'', b'a' * 31, b'a' * 33, 'a' * 32):
            with self.assertRaises(VaultError):
                BrowserVault(self.directory, key)
        for owner in (b'', '', ' ', None, 1, 'a' * 513):
            with self.assertRaises(VaultError):
                self.vault.put(owner, ORIGIN, self.payload)
        for snapshot in (b'', 'abc', None, b'x' * (MAX_PROFILE_BYTES + 1)):
            with self.assertRaises(VaultError):
                self.vault.put(OWNER, ORIGIN, snapshot)
        handle = self.vault.put(OWNER, ORIGIN, self.payload, MAX_PROFILE_SECONDS)
        self.vault.acquire(OWNER, handle, ORIGIN, MAX_LEASE_SECONDS)
        for ttl in (0, -1, True, 1.5, None, MAX_PROFILE_SECONDS + 1):
            with self.assertRaises(VaultError):
                self.vault.put(OWNER, ORIGIN, self.payload, ttl)
            with self.assertRaises(VaultError):
                self.vault.acquire(OWNER, handle, ORIGIN, ttl)
        with self.assertRaises(VaultError):
            self.vault.acquire(OWNER, handle, ORIGIN, MAX_LEASE_SECONDS + 1)
        for invalid in (None, '', '../outside', '/' * 43, 'a' * 44):
            with self.assertRaises(VaultError):
                self.vault.status(OWNER, invalid)
            with self.assertRaises(VaultError):
                self.vault.consume(OWNER, invalid, ORIGIN)

    def test_wrong_key_and_tampering_fail_closed(self):
        handle = self.vault.put(OWNER, ORIGIN, self.payload)
        lease = self.vault.acquire(OWNER, handle, ORIGIN)
        wrong = BrowserVault(self.directory, secrets.token_bytes(32), clock=lambda: self.now)
        with self.assertRaises(VaultError):
            wrong.status(OWNER, handle)
        with self.assertRaises(VaultError):
            wrong.consume(OWNER, lease, ORIGIN)
        with closing(sqlite3.connect(self.storage)) as db:
            for change in ('UPDATE leases SET expires=expires+1',
                           'UPDATE leases SET proof=zeroblob(28)',
                           'UPDATE profiles SET expires=expires+1',
                           'UPDATE profiles SET snapshot=zeroblob(28)'):
                db.execute(change)
                db.commit()
                with self.assertRaises(VaultError) as failure:
                    self.vault.consume(OWNER, lease, ORIGIN)
                self.assertEqual(str(failure.exception), 'Browser session unavailable')
                self.vault.revoke(OWNER, handle)
                handle = self.vault.put(OWNER, ORIGIN, self.payload)
                lease = self.vault.acquire(OWNER, handle, ORIGIN)
        self.assertTrue(self.vault.consume(OWNER, lease, ORIGIN) == self.payload)

    def test_reject_unsafe_storage(self):
        alias = self.directory.parent / 'alias'
        alias.symlink_to(self.directory)
        with self.assertRaises(VaultError):
            BrowserVault(alias, self.key)
        self.directory.chmod(0o755)
        with self.assertRaises(VaultError):
            self.vault.cleanup()
        self.directory.chmod(0o700)
        self.storage.chmod(0o644)
        with self.assertRaises(VaultError):
            self.reopen()
        original = self.storage.rename(self.directory / 'original')
        self.storage.symlink_to(original)
        with self.assertRaises(VaultError):
            self.reopen()


if __name__ == '__main__':
    unittest.main()
