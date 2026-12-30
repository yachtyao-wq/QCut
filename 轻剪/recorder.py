"""Loopback RTMP recorder. Only finalized segments are visible to the editor."""
import atexit
import json
import hashlib
import os
import re
import secrets
import shutil
import signal
import subprocess
import threading
import time
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

PORT = 19372
HOST = '127.0.0.1'
MAX_SEGMENT_SECONDS = 3600
ROOT = Path(os.environ.get('QJ_RECORD_DIR') or Path.home() / 'Movies' / '轻剪录制').expanduser().resolve()
LOCK = threading.Lock()
MAX_STREAMS = 3
sessions = {}


def ffmpeg_path():
    for command in (os.environ.get('QJ_FFMPEG'), 'ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'):
        if command and shutil.which(command):
            return shutil.which(command)
    try:
        import imageio_ffmpeg
        path = imageio_ffmpeg.get_ffmpeg_exe()
        if shutil.which(path):
            return path
    except (ImportError, RuntimeError):
        pass
    # Also support the user's existing standalone imageio installation under uv.
    if os.sys.platform == 'darwin':
        from platform import machine
        arch = 'aarch64' if machine() == 'arm64' else 'x86_64'
        pattern = 'archive-v*/' + '*/imageio_ffmpeg/binaries/ffmpeg-macos-' + arch + '-v*'
        for exe in sorted((Path.home() / '.cache' / 'uv').glob(pattern), reverse=True):
            if exe.is_file() and os.access(exe, os.X_OK):
                return str(exe)
    return None


def arguments(exe, url, seconds, transcode, prefix):
    if not isinstance(url, str) or len(url) > 4096 or re.search(r'[\s\\\x00-\x1f]', url):
        raise ValueError('请输入有效的 RTMP 或 RTMPS 地址')
    try:
        u = urlsplit(url)
        valid = (u.scheme in ('rtmp', 'rtmps') and u.hostname and u.path.strip('/') and
                 u.username is None and u.password is None and not u.fragment and u.port != 0)
    except ValueError:
        valid = False
    if not valid:
        raise ValueError('请输入有效的 RTMP 或 RTMPS 地址')
    if type(seconds) is not int or not 1 <= seconds <= MAX_SEGMENT_SECONDS:
        raise ValueError(f'分段时长须为 1 至 {MAX_SEGMENT_SECONDS} 之间的整数秒')
    args = [exe, '-hide_banner', '-loglevel', 'error', '-stdin' if os.name == 'nt' else '-nostdin', '-rw_timeout', '12000000',
            '-protocol_whitelist', 'rtmp,rtmps,tcp,tls', '-rtmp_live', 'live', '-f', 'flv',
            '-i', url, '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1']
    if transcode:
        args += ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
                 '-force_key_frames', 'expr:gte(t,n_forced*%d)' % seconds, '-sc_threshold', '0',
                 '-c:a', 'aac', '-ar', '48000', '-b:a', '160k']
    else:
        args += ['-c', 'copy']
    return args + ['-f', 'segment', '-segment_format', 'mp4', '-segment_time', str(seconds),
                   '-reset_timestamps', '1', '-segment_list_type', 'flat', '-segment_list', 'pipe:1',
                   prefix + '-%06d.mp4']


def session_digest(session):
    return hashlib.sha256(session.encode('ascii')).hexdigest()


class Recording:
    backoff = (2, 5, 10, 20, 30)

    def __init__(self, session, data):
        exe = ffmpeg_path()
        if not exe:
            raise ValueError('找不到 FFmpeg，请先安装 FFmpeg 或设置 QJ_FFMPEG。')
        self.session = session
        self.target = data.get('target') if data.get('target') in ('V1','V2','V3','bin') else ''
        self.prefix = self.new_prefix()
        self.folder = ROOT / self.prefix
        self.seconds = data.get('seconds')
        self.command = arguments(exe, data.get('url'), self.seconds, data.get('transcode') is True, self.prefix)
        self.managed = data.get('managed', 0)
        if type(self.managed) is not int or not 0 <= self.managed <= 720:
            raise ValueError('本机托管时长须为 1 至 720 分钟')
        self.folder.mkdir(mode=0o700, parents=True, exist_ok=False)
        if shutil.disk_usage(self.folder).free < 512 * 1024**2:
            raise ValueError('可用磁盘空间低于 512 MB，请清理后再录制')
        self.files = []
        self.events = []
        self.error = ''
        self.closed = False
        self.retry_at = self.stop_at = self.timeout_at = self.lost_at = None
        self.failures = self.batch = self.total_bytes = 0
        self.remaining = None
        self.wake = threading.Event()
        self.heartbeat = self.start = time.monotonic()
        self.record({'session':session_digest(session)})
        self.launch()
        threading.Thread(target=self.read, daemon=True).start()
        threading.Thread(target=self.watch, daemon=True).start()

    @staticmethod
    def new_prefix():
        return datetime.now().strftime('%Y%m%d-%H%M%S') + '-' + secrets.token_hex(3)

    def record(self, item):
        with (self.folder/'segments.jsonl').open('a',encoding='utf-8') as journal:
            journal.write(json.dumps(item)+'\n')
            journal.flush()
            os.fsync(journal.fileno())

    def event(self, text):
        self.events = (self.events + [datetime.now().strftime('%H:%M:%S') + ' ' + text])[-20:]

    def launch(self):
        # New prefix per reconnect prevents overwrite and accidental timeline joining.
        self.prefix = self.new_prefix() if self.batch else self.prefix
        self.last_data = time.monotonic()
        self.timeout_at = self.retry_at = None
        self.proc = subprocess.Popen(self.command[:-1]+[self.prefix+'-%06d.mp4'], cwd=self.folder,
                                     stdin=subprocess.PIPE if os.name == 'nt' else subprocess.DEVNULL,
                                     stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                     creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0,
                                     start_new_session=(os.name == 'posix'))
        self.batch += 1

    def read(self):
        while True:
            rejected = threading.Event()
            def diagnostics(stream):
                with stream:
                    for line in stream:
                        if re.search(rb'\b(401|403)\b|unauthorized|authentication failed|access denied|forbidden',line,re.I):
                            rejected.set()
            reader=threading.Thread(target=diagnostics, args=(self.proc.stderr,), daemon=True)
            reader.start()
            with self.proc.stdout as stream:
                for line in stream:
                    name = line.decode('ascii','ignore').strip()
                    if not re.fullmatch(re.escape(self.prefix)+r'-\d{6,}\.mp4',name):
                        continue
                    path = self.folder / name
                    try:
                        size = path.stat().st_size
                        if size <= 512:
                            continue
                        with LOCK:
                            self.record({'name':name,'size':size,'batch':self.batch})
                            self.files.append(path)
                            self.total_bytes += size
                            self.last_data = time.monotonic()
                            if self.lost_at is not None:
                                self.event('重新收到完整分段')
                            self.failures = 0
                            self.lost_at = None
                    except OSError:
                        with LOCK:
                            self.stop('分段登记失败，请检查磁盘及本机原件。')
            self.proc.wait()
            reader.join(timeout=1)
            with LOCK:
                if rejected.is_set() and not self.stop_at:
                    self.stop('直播源拒绝访问，请更新地址或重新授权。')
                if self.stop_at:
                    self.closed = True
                    return
                now = time.monotonic()
                self.lost_at = self.lost_at or now
                wait = self.backoff[min(self.failures,len(self.backoff)-1)]
                self.failures += 1
                self.retry_at = now+wait
                self.event('直播源中断，%d 秒后重试' % wait)
                self.wake.clear()
            self.wake.wait(wait)
            with LOCK:
                if self.stop_at or time.monotonic()-self.lost_at >= 300:
                    if not self.stop_at:
                        self.stop('重连已达 5 分钟，请检查直播源后手动重新录制。')
                    self.closed = True
                    return
                try:
                    self.launch()
                except OSError:
                    self.error = '无法重新启动 FFmpeg，请检查本机服务。'
                    self.closed = True
                    return

    def interrupt(self):
        if self.proc.poll() is None:
            try:
                if os.name == 'nt':
                    self.proc.stdin.write(b'q\n')
                    self.proc.stdin.flush()
                else:
                    self.proc.send_signal(signal.SIGINT)
            except OSError:
                pass

    def stop(self, reason=''):
        if self.stop_at or self.closed:
            return
        self.stop_at = time.monotonic()
        self.error = reason
        self.wake.set()
        self.interrupt()

    def watch(self):
        while not self.closed:
            time.sleep(1)
            with LOCK:
                now = time.monotonic()
                if self.stop_at:
                    if now-self.stop_at > 10 and self.proc.poll() is None:
                        self.error = '录制进程无响应，末段可能不完整。'
                        self.proc.kill()
                    continue
                if self.managed and now-self.start >= self.managed*60:
                    self.stop('已达到本机托管时限。')
                elif not self.managed and now-self.heartbeat > 120:
                    self.stop('编辑器连接超时，已停止录制。')
                elif self.lost_at and now-self.lost_at>=300 and now-self.last_data>self.seconds+10:
                    self.stop('重连超时，请检查直播地址与网络。')
                elif self.timeout_at:
                    if now-self.timeout_at>10 and self.proc.poll() is None:
                        self.proc.kill()
                elif not self.retry_at and now-self.last_data > self.seconds+45:
                    self.timeout_at=now
                    self.event('分段等待超时')
                    self.interrupt()
                try:
                    free=shutil.disk_usage(self.folder).free-512*1024**2
                    if free<0:
                        self.stop('磁盘空间不足，已停止录制。')
                    elif self.total_bytes:
                        rate = sum(r.total_bytes/max(.001,now-r.start) for r in sessions.values() if not r.closed)
                        self.remaining = int(free/rate/60) if rate else None
                except OSError:
                    self.stop('录制目录不可用，已停止录制。')


def recover(session, folder):
    """Read only journaled files. A partial trailer is never imported on restart."""
    if not isinstance(folder,str) or not re.fullmatch(r'\d{8}-\d{6}-[0-9a-f]{6}',folder):
        raise ValueError('场次无效')
    path = ROOT/folder
    if path.is_symlink() or not (path/'segments.jsonl').is_file():
        raise ValueError('未找到该场次的本机清单')
    files=[]
    with (path/'segments.jsonl').open(encoding='utf-8') as log:
        if json.loads(log.readline()).get('session')!=session_digest(session):
            raise ValueError('场次授权不匹配')
        for line in log:
            if not line.endswith('\n'):
                break
            row=json.loads(line)
            name=row.get('name','')
            if not re.fullmatch(r'\d{8}-\d{6}-[0-9a-f]{6}-\d{6,}\.mp4',name):
                raise ValueError('分段清单格式错误')
            item=path/name
            if item.is_symlink() or not item.is_file() or item.stat().st_size!=row.get('size'):
                raise ValueError('录制分段已移动或大小不符，请检查原件。')
            files.append(item)
    return path,files


def select_segment(files,index):
    if type(index) is not int or not 0<=index<len(files):
        raise ValueError('分段尚未就绪')
    return files[index]


def monitor(stop=False, folder=None):
    with LOCK:
        active = [r for r in sessions.values() if not r.closed]
        if not active:
            return {'active':False}
        now = time.monotonic()
        streams = []
        for r in active:
            if stop and (folder is None or folder == r.folder.name):
                r.stop()
            streams.append(dict(folder=r.folder.name, target=r.target, count=len(r.files),
                                elapsed=int(now-r.start), managed=r.managed, events=r.events[-3:],
                                stopping=bool(r.stop_at), reconnecting=bool(r.lost_at)))
        return dict(active=True, streams=streams, count=sum(r['count'] for r in streams),
                    elapsed=max(r['elapsed'] for r in streams), managed=active[0].managed,
                    events=active[0].events)


def ffmpeg_ready():
    exe = ffmpeg_path()
    if not exe:
        return False
    try:
        return subprocess.run([exe, '-version'], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, timeout=4,
                              creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def dispatch(data):
    action = data.get('action')
    if action == 'check':
        return {'available': ffmpeg_ready(), 'folder': str(ROOT),
                'maxSegmentSeconds': MAX_SEGMENT_SECONDS,'recovery':True, 'maxStreams':MAX_STREAMS}
    session = data.get('session')
    if not isinstance(session, str) or not re.fullmatch('[a-f0-9]{32}', session):
        raise ValueError('无效的录制会话')
    with LOCK:
        r = sessions.get(session)
        if action == 'start' and r is None:
            # Reserve a slot under the same lock as process startup. Keep closed
            # sessions until the next start; late downloads use the journal.
            for key in [k for k, rec in sessions.items() if rec.closed]:
                del sessions[key]
            if len(sessions) >= MAX_STREAMS:
                raise ValueError('本机最多同时录制三路直播，请先停止其中一路。')
            r = sessions[session] = Recording(session, data)
        if not r:
            if action not in ('status','segment','stop') or 'folder' not in data:
                raise ValueError('录制会话已结束，请从本机录制目录导入已保存的 MP4。')
            folder, files = recover(session,data['folder'])
            if action=='segment':
                return select_segment(files,data.get('index'))
            return {'folder':str(folder),'count':len(files),'closed':True,'elapsed':0,'events':['从本机清单找回已封装分段']}
        r.heartbeat = time.monotonic()
        if action == 'stop':
            r.stop()
        elif action == 'segment':
            return select_segment(r.files,data.get('index'))
        elif action=='retry':
            if r.retry_at and not r.stop_at:
                r.wake.set()
        elif action not in ('start', 'status'):
            raise ValueError('请求无效')
        return {'folder':str(r.folder), 'count':len(r.files), 'closed':r.closed,
                'retry':max(0,int(r.retry_at-time.monotonic()+1)) if r.retry_at and not r.stop_at else 0,
                'reconnecting':bool(r.lost_at and not r.stop_at),'remaining':r.remaining,
                'managed':r.managed,'events':r.events,'takeFolder':r.folder.name,
                'stopping':bool(r.stop_at), 'error':r.error, 'elapsed':int(time.monotonic()-r.start)}


@atexit.register
def shutdown():
    with LOCK:
        pending = [r for r in sessions.values() if not r.closed]
        for r in pending:
            r.stop()
    deadline = time.monotonic()+6
    for r in pending:
        try:
            r.proc.wait(timeout=max(0,deadline-time.monotonic()))
        except subprocess.TimeoutExpired:
            r.proc.kill()
            r.proc.wait()
