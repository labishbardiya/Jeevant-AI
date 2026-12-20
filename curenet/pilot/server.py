from http.server import HTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from subprocess import run, SubprocessError
import secrets, webbrowser, sys

key = secrets.token_urlsafe()
page = Path(__file__).with_name('index.html').read_bytes().replace(b'KEY_HERE',key.encode())

def extract(data):
    def call(*cmd):
        return run(cmd,input=data,capture_output=True,timeout=20,check=True).stdout.decode()
    if data.startswith(b'%PDF'):
        info = call('pdfinfo','-')
        if not 1 <= int(info.split('Pages:')[1].split()[0]) <= 10:
            raise ValueError
        text=call('pdftotext','-layout','-','-')
        if any(not page.strip() for page in text.removesuffix('\f').split('\f')):
            raise ValueError
        return text
    if data.startswith((b'\x89PNG',b'\xff\xd8')):
        return call('tesseract','stdin','stdout','--psm','6')
    raise ValueError

class Handler(BaseHTTPRequestHandler):
    def reply(self,body,kind):
        self.send_response(200)
        self.send_header('Content-Type',kind+'; charset=utf-8')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Security-Policy',"default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src blob:; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.headers.get('Host')==host and self.path=='/workspace.js':
            self.reply(Path(__file__).with_name('workspace.js').read_bytes(),'application/javascript')
        elif self.headers.get('Host')==host and self.path=='/':
            self.reply(page,'text/html')
        else:
            self.send_error(404)

    def do_POST(self):
        if self.headers.get('Host')!=host or self.headers.get('X-Review')!=key or self.path!='/extract':
            return self.send_error(403)
        try:
            size=int(self.headers.get('Content-Length',0))
            if not 0<size<=8000000:
                raise ValueError
            text=extract(self.rfile.read(size)).strip()
            if not text or len(text)>30000:
                raise ValueError
            self.reply(text.encode(),'text/plain')
        except (ValueError,IndexError,OSError,SubprocessError):
            self.send_error(422)

if __name__=='__main__':
    if '--extract' in sys.argv:
        text=extract(sys.stdin.buffer.read(8000001)).strip()
        if not text or len(text)>30000:
            sys.exit(1)
        sys.stdout.write(text)
        sys.exit()
    server=HTTPServer(('127.0.0.1',0),Handler)
    host='127.0.0.1:'+str(server.server_port)
    print('http://'+host,flush=True)
    if '--test' not in sys.argv:
        webbrowser.open('http://'+host)
    server.serve_forever()
