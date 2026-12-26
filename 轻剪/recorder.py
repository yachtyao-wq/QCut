"""Loopback RTMP recorder. Only finalized segments are visible to the editor."""
import atexit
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
current = None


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


class Recording:
    def __init__(self, session, data):
        exe = ffmpeg_path()
        if not exe:
            raise ValueError('找不到 FFmpeg，请先安装 FFmpeg 或设置 QJ_FFMPEG。')
        self.session = session
        prefix = datetime.now().strftime('%Y%m%d-%H%M%S') + '-' + secrets.token_hex(3)
        self.folder = ROOT / prefix
        command = arguments(exe, data.get('url'), data.get('seconds'), data.get('transcode') is True, prefix)
        # FFmpeg only reports a segment after the next keyframe and MP4 close.
        self.first_segment_timeout = data['seconds'] + 45
        self.folder.mkdir(mode=0o700, parents=True, exist_ok=False)
        if shutil.disk_usage(self.folder).free < 512 * 1024**2:
            raise ValueError('可用磁盘空间低于 512 MB，请清理后再录制')
        self.files = []
        self.error = ''
        self.closed = False
        self.stop_at = None
        self.heartbeat = self.start = time.monotonic()
        self.proc = subprocess.Popen(command, cwd=self.folder,
                                     stdin=subprocess.PIPE if os.name == 'nt' else subprocess.DEVNULL,
                                     stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                     start_new_session=(os.name == 'posix'))
        threading.Thread(target=self.read, daemon=True).start()
        threading.Thread(target=self.watch, daemon=True).start()

    def read(self):
        # The segment muxer writes a line only after closing the MP4 trailer.
        try:
            with self.proc.stdout as stream:
                for line in stream:
                    name = line.decode('ascii', 'ignore').strip()
                    if not re.fullmatch(re.escape(self.folder.name) + r'-\d{6,}\.mp4', name):
                        continue
                    path = self.folder / name
                    if path.is_file() and path.stat().st_size > 512:
                        with LOCK:
                            self.files.append(path)
        finally:
            self.proc.wait()
            with LOCK:
                if not self.stop_at:
                    self.error = ('直播连接已断开，已录制的片段仍可使用。' if self.files else
                                  '未收到有效视频。请检查地址、网络和直播状态，或改用兼容转码。')
                self.closed = True
                if not self.files:
                    try:
                        self.folder.rmdir()
                    except OSError:
                        pass

    def stop(self, reason=''):
        if self.stop_at or self.closed:
            return
        self.stop_at = time.monotonic()
        self.error = reason
        if self.proc.poll() is None:
            if os.name == 'nt':
                # TerminateProcess skips the final MP4 trailer. Ask FFmpeg to finish first.
                try:
                    self.proc.stdin.write(b'q\n')
                    self.proc.stdin.flush()
                except OSError:
                    pass
            else:
                self.proc.send_signal(signal.SIGINT)

    def watch(self):
        while self.proc.poll() is None:
            time.sleep(1)
            with LOCK:
                now = time.monotonic()
                if self.stop_at:
                    if now - self.stop_at > 10 and self.proc.poll() is None:
                        self.error = '录制进程无响应，末段可能不完整。'
                        self.proc.kill()
                elif now - self.heartbeat > 120:
                    self.stop('编辑器连接超时，已停止录制。')
                elif not self.files and now - self.start > self.first_segment_timeout:
                    self.stop('等待首段超时，请检查直播源或使用兼容转码。')
                else:
                    try:
                        if shutil.disk_usage(self.folder).free < 512 * 1024**2:
                            self.stop('磁盘空间不足，已停止录制。')
                    except OSError:
                        self.stop('录制目录不可用，已停止录制。')


def ffmpeg_ready():
    exe = ffmpeg_path()
    if not exe:
        return False
    try:
        return subprocess.run([exe, '-version'], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, timeout=4).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def dispatch(data):
    global current
    action = data.get('action')
    if action == 'check':
        return {'available': ffmpeg_ready(), 'folder': str(ROOT),
                'maxSegmentSeconds': MAX_SEGMENT_SECONDS}
    session = data.get('session')
    if not isinstance(session, str) or not re.fullmatch('[a-f0-9]{32}', session):
        raise ValueError('无效的录制会话')
    with LOCK:
        if action == 'start' and (not current or current.session != session):
            if current and not current.closed:
                raise ValueError('本机正在录制另一路直播，请先停止该录制。')
            current = Recording(session, data)
        r = current
        if not r or session != r.session:
            raise ValueError('录制会话已结束，请从本机录制目录导入已保存的 MP4。')
        r.heartbeat = time.monotonic()
        if action == 'stop':
            r.stop()
        elif action == 'segment':
            i = data.get('index')
            if type(i) is not int or not 0 <= i < len(r.files):
                raise ValueError('分段尚未就绪')
            return r.files[i]
        elif action not in ('start', 'status'):
            raise ValueError('请求无效')
        return {'folder':str(r.folder), 'count':len(r.files), 'closed':r.closed,
                'stopping':bool(r.stop_at), 'error':r.error, 'elapsed':int(time.monotonic()-r.start)}


@atexit.register
def shutdown():
    if current and not current.closed:
        with LOCK:
            current.stop()
        try:
            current.proc.wait(timeout=6)
        except subprocess.TimeoutExpired:
            current.proc.kill()
            current.proc.wait()
