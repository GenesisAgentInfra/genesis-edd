"""In the isolated main container. Only provider operations cross the read-only socket."""
import base64
import json
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class Proxy(BaseHTTPRequestHandler):
    def operation(self):
        # The base handler normalizes //, which can alias a frozen page.
        if self.requestline.split()[1].startswith('//'):
            self.send_error(400)
            return
        n = int(self.headers.get('Content-Length',0))
        if n < 0 or n > 65536:
            self.send_error(413)
            return
        msg = {'service':self.server.service,'method':self.command,'path':self.path,
               'headers':dict(self.headers),'body':base64.b64encode(self.rfile.read(n)).decode()}
        with socket.socket(socket.AF_UNIX) as conn:
            conn.settimeout(32 if self.server.service == '@screen' else 22)
            conn.connect('/opt/edd-bus/socket')
            conn.sendall(json.dumps(msg).encode()+b'\n')
            code,answer,headers = json.loads(conn.makefile('rb').readline())
        mime = next((v for k,v in headers.items() if k.lower()=='content-type'),'application/json')
        body = (answer if isinstance(answer,str) and 'json' not in mime else json.dumps(answer,ensure_ascii=False)).encode()
        if (mime == 'application/octet-stream' or (self.server.service == '@screen' and mime == 'image/png')) and isinstance(answer,dict) and 'content_base64' in answer:
            body = base64.b64decode(answer['content_base64'],validate=True)
        if code in (204, 304) or (code == 202 and answer is None):
            body = b''
        self.send_response(code)
        for k,v in headers.items():
            if k.lower() not in ('content-type','content-length','connection','transfer-encoding'):
                self.send_header(k,str(v))
        self.send_header('Content-Type',mime)
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = do_PUT = do_DELETE = do_PATCH = operation

    def log_message(self,*args):
        pass


if __name__=='__main__':
    for service,host in json.loads(Path('/opt/edd-bus/hosts.json').read_bytes()).items():
        server = ThreadingHTTPServer((host,19091 if service == '@screen' else 8080),Proxy)
        server.service = service
        threading.Thread(target=server.serve_forever,daemon=True).start()
    Path('/tmp/edd-proxy.ready').touch()
    threading.Event().wait()
