"""Local static files, video byte ranges and loopback RTMP capture."""
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
import json, os, re, secrets, shutil, webbrowser, sys, signal, subprocess
import threading, time
import recorder, speech

runtime_only = '--runtime' in sys.argv
grants = {}
grant_lock = threading.Lock()

def grant(origin):
    if not isinstance(origin, str) or not (origin == 'null' or re.fullmatch(r'https://[^/\s]+', origin)):
        raise ValueError('请从单文件版或 HTTPS 网站连接。')
    key = secrets.token_urlsafe(32)
    with grant_lock:
        if len(grants) >= 32:
            del grants[min(grants, key=lambda k: grants[k][1])]
        grants[key] = (origin, time.monotonic())
    return {'key': key}

def authorized(origin, key):
    with grant_lock:
        entry = grants.get(key)
        now = time.monotonic()
        if not entry or entry[0] != origin or now - entry[1] > 12 * 3600:
            return False
        grants[key] = (origin, now)
        return True

class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Content-Security-Policy', "frame-ancestors 'none'")
        super().end_headers()

    def allowed_host(self):
        return self.headers.get('Host') in ('127.0.0.1:19372', 'localhost:19372')

    def cors(self):
        origin = self.headers.get('Origin', '')
        if origin == 'null' or origin.startswith('https://') or origin == 'http://' + self.headers.get('Host', ''):
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Allow-Methods', 'POST')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-QJ-Key, X-QJ-Language, X-QJ-Prompt')
            self.send_header('Access-Control-Expose-Headers', 'X-QJ-Name, X-QJ-Time')
            self.send_header('Access-Control-Allow-Private-Network', 'true')

    def do_OPTIONS(self):
        if not self.allowed_host() or self.path not in ('/api/live','/api/speech','/api/forget','/api/offline-status'):
            return self.send_error(404)
        self.send_response(204)
        self.cors()
        self.end_headers()

    def reply(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.cors()
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path not in ('/api/live','/api/pair','/api/speech','/api/profile','/api/monitor','/api/forget','/api/offline-status') or not self.allowed_host():
            return self.send_error(404)
        origin = self.headers.get('Origin')
        same = origin == 'http://' + self.headers['Host']
        if self.path == '/api/offline-status':
            return self.reply({'offline':speech.offline_ready()})
        if self.path == '/api/forget':
            speech.forget(self.headers.get('X-QJ-Key'))
            return self.reply({'ok':True})
        if self.path == '/api/speech':
            from urllib.parse import unquote
            try:
                size = int(self.headers.get('Content-Length','0'))
                if not 44 < size <= 4000000 or self.headers.get_content_type() != 'audio/wav':
                    raise ValueError('音频格式或分段大小错误')
                return self.reply(speech.transcribe(origin,self.headers.get('X-QJ-Key'),self.rfile.read(size),
                    self.headers.get('X-QJ-Language','zh'),unquote(self.headers.get('X-QJ-Prompt',''))))
            except ValueError as err:
                return self.reply({'error':str(err)},400)
        if not same and (self.path in ('/api/pair','/api/profile','/api/monitor') or not authorized(origin, self.headers.get('X-QJ-Key'))):
            return self.reply({'error':'本机授权已失效，请再次点击「开始录制」并允许连接。'},403)
        try:
            size = int(self.headers.get('Content-Length','0'))
            if not 0 < size < 8192 or self.headers.get_content_type() != 'application/json':
                raise ValueError('无效请求')
            data = json.loads(self.rfile.read(size))
            if not isinstance(data,dict):
                raise ValueError('无效请求')
            if self.path == '/api/monitor':
                return self.reply(recorder.monitor(data.get('stop') is True, data.get('folder')))
            if self.path == '/api/profile':
                return self.reply(speech.configure(data))
            if self.path == '/api/pair':
                return self.reply(grant(data.get('origin')))
            result = recorder.dispatch(data)
            if isinstance(result,dict):
                return self.reply(result)
            with result.open('rb') as source:
                stat = os.fstat(source.fileno())
                self.send_response(200)
                self.cors()
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Content-Type', 'video/mp4')
                self.send_header('Content-Length', str(stat.st_size))
                self.send_header('X-QJ-Name', result.name)
                self.send_header('X-QJ-Time', str(stat.st_mtime_ns // 1000000))
                self.end_headers()
                shutil.copyfileobj(source, self.wfile, length=256*1024)
        except (ConnectionResetError, BrokenPipeError):
            pass
        except ValueError as e:
            self.reply({'error':str(e)},400)
        except OSError:
            self.reply({'error':'请检查 FFmpeg、录制文件和本机目录写入权限。'},500)

    def log_message(self, fmt, *args):
        if getattr(self, 'path', '') != '/api/live':
            super().log_message(fmt,*args)

    def do_HEAD(self):
        if not self.allowed_host() or (runtime_only and self.path not in ('/pair.html','/speech.html','/monitor.html')):
            return self.send_error(404)
        super().do_HEAD()

    def do_GET(self):
        if not self.allowed_host():
            return self.send_error(403)
        if runtime_only and self.path not in ('/pair.html','/speech.html','/monitor.html'):
            if self.path == '/':
                return self.reply({'status':'央视频轻剪录制服务已启动，请返回剪辑网页。'})
            return self.send_error(404)
        path = self.translate_path(self.path)
        match = re.fullmatch(r'bytes=(\d+)-(\d*)', self.headers.get('Range', ''))
        try:
            if not match or not os.path.isfile(path):
                return super().do_GET()
            size = os.path.getsize(path)
            start = int(match[1])
            end = min(size - 1, int(match[2] or size - 1))
            if start > end:
                return self.send_error(416)
            self.send_response(206)
            self.send_header('Content-Type', self.guess_type(path))
            self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
            self.send_header('Content-Length', str(end-start+1))
            self.send_header('Accept-Ranges', 'bytes')
            self.end_headers()
            with open(path, 'rb') as file:
                file.seek(start)
                while start <= end:
                    chunk = file.read(min(256*1024,end-start+1))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    start += len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

if __name__ == '__main__':
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    installed = runtime_only and '--installed' in sys.argv
    if installed:
        if os.name == 'nt':
            os.environ['QJ_FFMPEG'] = os.path.abspath('../runtime/ffmpeg.exe')
        if (not os.path.isfile('pair.html') or not os.path.isfile(os.environ.get('QJ_FFMPEG', ''))
                or not recorder.ffmpeg_ready()):
            sys.exit('录制组件检查失败，请重新安装 QCut Recorder。')
        if '--check-install' in sys.argv:
            if not speech.offline_ready() or speech.weights.stat().st_size != 190085487:
                sys.exit('离线字幕组件不完整，请重新安装 QCut Recorder。')
            subprocess.run([speech.engine, '--help'], timeout=10, check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            sys.exit(0)
    try:
        server = ThreadingHTTPServer((recorder.HOST, recorder.PORT), Handler)
    except OSError:
        if installed:
            print('端口 19372 已占用，请检查是否已有录制服务运行。', file=sys.stderr)
            sys.exit(3)
        sys.exit('本机端口 19372 已占用。若已启动央视频轻剪，请使用原来的窗口。')
    print('央视频轻剪本机录制服务已启动，使用期间请保持此窗口打开。')
    if runtime_only:
        print('请返回央视频轻剪网页，在拉流录制或自动字幕中确认连接。')
        print('本机录制状态与停止  http://127.0.0.1:19372/monitor.html')
    else:
        print('本机入口  http://127.0.0.1:19372/')
        print('本机入口可直接录制。单文件版和网站版请在弹窗确认连接。')
    print('录制目录  ' + str(recorder.ROOT))
    if not recorder.ffmpeg_path():
        print('未找到 FFmpeg，请将 FFmpeg 加入 PATH 或设置 QJ_FFMPEG。')
    if '--open' in sys.argv:
        url = 'http://127.0.0.1:19372/'
        if sys.platform == 'darwin' and os.path.isdir('/Applications/Google Chrome.app'):
            subprocess.Popen(['/usr/bin/open', '-a', 'Google Chrome', url])
        else:
            webbrowser.open(url)
    if installed and '--tray' in sys.argv:
        # Only the Windows tray owns the write end. EOF also covers a crash.
        def watch_tray():
            try:
                sys.stdin.buffer.read(1)
            finally:
                server.shutdown()
        threading.Thread(target=watch_tray, daemon=True).start()
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
