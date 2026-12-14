"""Offline HTTP proxy -> VM bus -> synthetic runner. No sockets, containers or browsers."""
import base64
import hashlib
import io
import json
import runpy
import shutil
import tempfile
import threading
import unittest
from contextlib import ExitStack
from http.client import IncompleteRead
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from vm import transport, vm


PNG = b'\x89PNG\r\n\x1a\nfixture'
ACTION = dict(action='click', x=7, y=4)


def encode(raw):
    return base64.b64encode(raw).decode()


def response(frame=PNG, **override):
    body = dict(png=encode(frame), sha256=hashlib.sha256(frame).hexdigest())
    return io.BytesIO(json.dumps({**body, **override}).encode())


class Wire:
    """The standard library handlers only need a readable stream and sendall()."""
    def __init__(self, data):
        self.raw = data
        self.output = bytearray()

    def makefile(self, mode, buffering):
        return io.BytesIO(self.raw)

    def sendall(self, raw):
        self.output.extend(raw)

    def settimeout(self, value):
        self.timeout = value


def http(handler, *, body=b'', token='candidate', service='@screen'):
    path = '/' if handler is vm.Seal else '/v1/action'
    raw = (f'POST {path} HTTP/1.0\r\nAuthorization: {token}\r\nContent-Length: {len(body)}\r\n'
           'Content-Type: application/json\r\n\r\n').encode() + body
    wire = Wire(raw)
    handler(wire, ('127.0.0.1', 1234), SimpleNamespace(service=service))
    headers, data = bytes(wire.output).split(b'\r\n\r\n', 1)
    return int(headers.split()[1]), headers, data


def bus(data):
    wire = Wire(json.dumps(data).encode() + b'\n')
    vm.Bus(wire, None, None)
    return json.loads(wire.output)


def message(**fields):
    return {**dict(service='@screen', method='POST', path='/v1/action', headers={},
                   body=encode(json.dumps(ACTION).encode())), **fields}


class ScreenTransportTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        control = dict(screen=True, token='private-bus-token', url='https://runner.invalid/job/twins')
        stack.enter_context(patch.multiple(vm, create=True, BUS=root/'bus', EVIDENCE=root/'evidence',
                                           ENV=root, CONTROL=control, local={}, hosted={}, receipt={}, auth={},
                                           seal_token='private-seal', frozen=threading.Event(),
                                           broken=threading.Event(), lock=threading.Lock()))
        self.send = stack.enter_context(patch.object(vm, 'urlopen', return_value=response()))
        self.log = stack.enter_context(patch('vm.vm.print'))
        stack.enter_context(patch.object(vm.time, 'sleep'))

    def test_screen_only_prepare_without_standin_or_hosted_session(self):
        def copy(name, target):
            shutil.copyfile(Path(vm.__file__).with_name(name), target)

        with patch.object(vm.shutil, 'copy2', side_effect=copy), patch.object(vm, 'background'), \
                patch.object(vm.socketserver, 'UnixStreamServer'), patch.object(vm, 'HTTPServer') as seal:
            seal.return_value.server_port = 54321
            self.assertEqual(vm.prepare({}, []), 'http://127.0.0.1:54321')
        self.assertEqual(json.loads((vm.BUS/'hosts.json').read_bytes()), {'@screen': '127.0.0.1'})
        self.assertEqual((vm.BUS/'transport.py').read_bytes(), Path(transport.__file__).read_bytes())
        self.assertEqual(vm.receipt, dict(hosted=[], vm_services=[]))
        self.send.assert_not_called()

    def test_reserved_service_and_missing_host_opt_in(self):
        vm.CONTROL.pop('screen')
        with patch.object(vm.shutil, 'copy2'), self.assertRaises(ValueError):
            vm.prepare({'@screen': '127.0.0.7'}, [])
        for opt_in in [None, False, 1, 'true']:
            vm.CONTROL['screen'] = opt_in
            self.assertEqual(bus(message(screen=True)), [404, {}, {}])
        self.send.assert_not_called()

    def test_vm_uses_host_grant_and_requires_sealing_even_without_services(self):
        options = dict(desktop=False, agent='test-agent', steps=1, services={}, screen=True)
        (vm.ENV/'options.json').write_text(json.dumps(options))
        with patch.object(vm, 'Path', side_effect=lambda path: vm.ENV/path), \
                patch.object(vm, 'LOGS', vm.ENV/'logs'), patch.object(vm.os, 'umask'), \
                patch.object(vm.tarfile, 'open'), patch.object(vm.subprocess, 'run') as run, \
                patch.object(vm, 'prepare', return_value='http://127.0.0.1:54321') as prepare:
            run.return_value.returncode = 0
            vm.CONTROL.pop('screen')
            vm.run()
            prepare.assert_not_called()
            self.assertNotIn('edd_hosted:HostedAgent', run.call_args.args[0])
            vm.CONTROL['screen'] = True
            with self.assertRaisesRegex(RuntimeError, 'evidence check'):
                vm.run()
            prepare.assert_called_once_with({}, [])
            self.assertIn('edd_hosted:HostedAgent', run.call_args.args[0])
            self.assertEqual(run.call_args.kwargs['env']['EDD_ADAPTER'], options['agent'])

    def test_proxy_binds_screen_on_dedicated_port(self):
        hosts = json.dumps({'@screen': '127.0.0.1', 'slack': '127.0.0.5'}).encode()
        with patch.object(Path, 'read_bytes', return_value=hosts), patch.object(Path, 'touch'), \
                patch('http.server.ThreadingHTTPServer') as http_server, patch('threading.Thread'), \
                patch('threading.Event'):
            runpy.run_path(transport.__file__, run_name='__main__')
        self.assertEqual([c.args[0] for c in http_server.call_args_list],
                         [('127.0.0.1', 19091), ('127.0.0.5', 8080)])

    def test_only_command_crosses_broker_and_only_png_returns(self):
        with patch.object(transport.socket, 'socket') as socket:
            conn = socket.return_value.__enter__.return_value

            def read(mode):
                request = json.loads(conn.sendall.call_args.args[0])
                return io.BytesIO(json.dumps(bus(request)).encode() + b'\n')

            conn.makefile.side_effect = read
            code, headers, frame = http(transport.Proxy, body=json.dumps(ACTION).encode())
            conn.connect.assert_called_once_with('/opt/edd-bus/socket')
            conn.settimeout.assert_called_once_with(32)
        self.assertEqual((code, frame), (200, PNG))
        self.assertIn(b'Content-Type: image/png', headers)
        self.assertIn(b'Cache-Control: no-store', headers)
        self.assertNotIn(vm.CONTROL['token'].encode(), headers + frame)
        request = self.send.call_args.args[0]
        self.assertEqual(request.full_url, vm.CONTROL['url'])
        self.assertEqual(request.get_header('Authorization'), 'Bearer ' + vm.CONTROL['token'])
        self.assertEqual(json.loads(request.data), dict(op='screen', sequence=1, action=ACTION))

    def test_paths_methods_and_size_rejected_before_dispatch(self):
        for path in ('//v1/action', '/__standin', '/v1/action?url=x', '/v1/action/', '/v1/browser/save',
                     '/v1/../action', 'https://other.test'):
            self.assertEqual(bus(message(path=path))[0], 403)
        for method in ('GET', 'DELETE', 'PUT', 'PATCH'):
            self.assertEqual(bus(message(method=method))[0], 403)
        with patch.object(transport.socket, 'socket') as socket:
            self.assertEqual(http(transport.Proxy, body=b'x' * 65537)[0], 413)
            socket.assert_not_called()
        self.send.assert_not_called()

    def test_extra_fields_out_of_bounds_and_free_text_stay_inside_vm(self):
        for action in (None, 'observe', {}, dict(action='goto', url='https://other.test'),
                       dict(action='observe', profile='private'), dict(action='type', text='private'),
                       dict(ACTION, x=False), dict(ACTION, y=-1), dict(ACTION, x=65536),
                       dict(ACTION, cdp='private'), dict(action='scroll', dy=0), dict(action='scroll', dy=1201)):
            self.assertEqual(bus(message(body=encode(json.dumps(action).encode()))), [403, {}, {}])
        self.send.assert_not_called()
        for action in (dict(action='observe'), dict(action='scroll', dy=-1200), ACTION):
            self.send.return_value = response()
            self.assertEqual(bus(message(body=encode(json.dumps(action).encode())))[0], 200)
            self.assertEqual(json.loads(self.send.call_args.args[0].data)['action'], action)

    def test_seal_blocks_all_later_actions_without_calling_twins(self):
        self.assertEqual(http(vm.Seal)[0], 403)
        self.assertFalse(vm.frozen.is_set())
        self.assertEqual(bus(message())[0], 200)
        self.send.return_value = io.BytesIO(b'{"sealed":true}')
        self.assertEqual(http(vm.Seal, token=vm.seal_token)[0], 204)
        self.assertTrue(vm.frozen.is_set())
        self.assertEqual(bus(message()), [409, {}, {}])
        self.assertEqual(self.send.call_count, 2)
        self.assertEqual(json.loads(self.send.call_args.args[0].data), dict(op='seal_screen',sequence=2))

    def test_unconfirmed_screen_seal_prevents_verification(self):
        self.send.return_value = io.BytesIO(b'{}')
        self.assertEqual(http(vm.Seal, token=vm.seal_token)[0], 502)
        self.assertTrue(vm.broken.is_set())
        self.assertEqual(bus(message()), [409, {}, {}])

    def test_tampered_frames_block_transport_and_sealing(self):
        for answer in (response(sha256='0' * 64), response(b'not a png'), response(png='%%%'),
                       response(PNG + bytes(6 << 20)), io.BytesIO(b'{}')):
            vm.broken.clear()
            vm.frozen.clear()
            self.send.return_value = answer
            self.assertEqual(bus(message()), [502, {}, {}])
            self.assertTrue(vm.broken.is_set())
            self.assertEqual(bus(message()), [409, {}, {}])
            self.assertEqual(http(vm.Seal, token=vm.seal_token)[0], 502)

    def test_incomplete_request_blocks_following_actions(self):
        wire = Wire(b'{"service":')
        vm.Bus(wire, None, None)
        self.assertEqual(json.loads(wire.output), [502, {}, {}])
        self.assertEqual(bus(message()), [409, {}, {}])
        self.send.assert_not_called()

    def test_disconnected_proxy_after_click_blocks_any_repeat(self):
        wire = Wire(json.dumps(message()).encode() + b'\n')
        with patch.object(wire, 'sendall', side_effect=BrokenPipeError()):
            vm.Bus(wire, None, None)
        self.assertTrue(vm.broken.is_set())
        self.assertEqual(bus(message()), [409, {}, {}])
        self.send.assert_called_once()
        self.assertEqual(http(vm.Seal, token=vm.seal_token)[0], 502)

    def test_invalid_bus_body_never_reaches_runner(self):
        for body in ('%%%', encode(b'not JSON')):
            vm.broken.clear()
            self.assertEqual(bus(message(body=body)), [502, {}, {}])
            self.assertTrue(vm.broken.is_set())
        self.send.assert_not_called()

    def test_interrupted_read_retries_same_click_with_identical_sequence(self):
        self.send.side_effect = [ConnectionResetError(), IncompleteRead(b'partial'), response()]
        self.assertEqual(bus(message())[0], 200)
        sent = [call.args[0].data for call in self.send.call_args_list]
        self.assertEqual(sent, [sent[0]] * 3)
        self.assertEqual(json.loads(sent[0]), dict(op='screen', sequence=1, action=ACTION))
        self.assertEqual(vm.CONTROL['sequence'], 1)
        self.assertFalse(vm.broken.is_set())

    def test_lost_response_fails_closed_and_redacts_diagnostics(self):
        self.send.side_effect = TimeoutError('private diagnostic')
        self.assertEqual(bus(message()), [502, {}, {}])
        self.assertEqual(self.send.call_count, 3)
        self.assertNotIn('sequence', vm.CONTROL)
        self.assertNotIn('private', str(self.log.call_args_list))
        self.assertEqual(http(vm.Seal, token=vm.seal_token)[0], 502)

    def test_keyboard_interrupt_propagates_without_repeating_action(self):
        self.send.side_effect = KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):
            bus(message())
        self.send.assert_called_once()
        self.assertNotIn('sequence', vm.CONTROL)


if __name__ == '__main__':
    unittest.main()
