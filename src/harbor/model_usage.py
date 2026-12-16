"""Opt-in model sidecar diagnostics. Never retain request bodies, names or headers."""
import hashlib
import threading


class Usage:
    def __init__(self):
        self.lock = threading.Lock()
        self.counts = dict(requests=0, user_messages=0, other=0, keysets={})

    def accepted(self, messages):
        # Hash only the sorted top-level field names, not user content. Cap
        # distinct shapes so even arbitrary model traffic cannot grow the log.
        with self.lock:
            counts = self.counts
            counts['requests'] += 1
            for message in messages:
                if not isinstance(message, dict) or message.get('role') != 'user':
                    continue
                counts['user_messages'] += 1
                try:
                    value = json.loads(message['content'])
                    if not isinstance(value, dict):
                        raise ValueError
                    keys = json.dumps(sorted(value), separators=(',', ':')).encode('ascii')
                except (KeyError, ValueError, TypeError, RecursionError):
                    counts['other'] += 1
                    continue
                key = hashlib.sha256(keys).hexdigest()
                shapes = counts['keysets']
                if key in shapes or len(shapes) < 32:
                    shapes[key] = shapes.get(key, 0) + 1
                else:
                    counts['other'] += 1

    def serve(self, handler):
        with self.lock:
            data = json.dumps(self.counts).encode('ascii')
        handler.send_response(200)
        handler.send_header('Content-Type', 'application/json')
        handler.send_header('Content-Length', str(len(data)))
        handler.end_headers()
        handler.wfile.write(data)


usage = Usage()
