import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
import replay_client as client
import hosted_client


class Fetch(unittest.TestCase):
    def test_registry_pin_verified_before_install_and_reused(self):
        origin = 'https://guide.example'
        fixture = client.capture(dict(origin=origin, pages=[dict(path='/', html='<p>Updated collection</p>')]))
        digest = hashlib.sha256(client.encode(fixture)).hexdigest()
        with tempfile.TemporaryDirectory() as directory, patch.object(hosted_client, 'request') as get:
            args = dict(action='fetch', digest=digest, origin=origin, cache=directory)
            get.return_value = fixture
            self.assertEqual(client.run(args)['cache'], 'created')
            self.assertEqual(client.run(args)['cache'], 'reused')
            get.assert_called_once_with('GET', '/v1/replays/'+digest)
            self.assertEqual((Path(directory) / (digest+'.json')).read_bytes(), client.encode(fixture))

    def test_refuse_changed_or_active_download_before_write(self):
        origin = 'https://guide.example'
        with tempfile.TemporaryDirectory() as directory, patch.object(hosted_client, 'request') as get:
            args = dict(action='fetch', digest='f'*64, origin=origin, cache=directory)
            get.return_value = client.capture(dict(origin=origin, pages=[dict(path='/', html='<h2>OK</h2>')]))
            with self.assertRaisesRegex(ValueError, 'mismatch'):
                client.run(args)
            get.return_value['pages'][0]['html'] += '<script>unexpected()</script>'
            args['digest'] = hashlib.sha256(client.encode(get.return_value)).hexdigest()
            with self.assertRaises(ValueError):
                client.run(args)
            get.side_effect = RuntimeError('private diagnostic')
            with self.assertRaisesRegex(client.ReplayError, '^Snapshot unavailable.*registry.$'):
                client.run(args)
            self.assertEqual(list(Path(directory).iterdir()), [])


if __name__ == '__main__':
    unittest.main()
