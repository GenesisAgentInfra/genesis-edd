"""Synthetic, non-streaming chat endpoint for local startup and wiring tests."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json


class Stub(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200 if self.path == '/health' else 404)
        self.end_headers()

    def do_POST(self):
        if self.path != '/v1/chat/completions':
            return self.send_error(404)
        try:
            size = int(self.headers.get('Content-Length', 0))
            if not 0 < size <= 1048576:
                return self.send_error(413)
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict) or not isinstance(data.get('messages'), list) or data.get('stream'):
                return self.send_error(400)
        except ValueError:
            return self.send_error(400)
        body = json.dumps({'id': 'local-stub', 'object': 'chat.completion', 'model': 'stub',
                           'choices': [{'index': 0, 'finish_reason': 'stop',
                                        'message': {'role': 'assistant', 'content': 'synthetic reply'}}]}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == '__main__':
    ThreadingHTTPServer(('0.0.0.0', 8080), Stub).serve_forever()
