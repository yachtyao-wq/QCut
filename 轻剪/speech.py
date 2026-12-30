"""One-session speech profiles. Secrets stay in the loopback process."""
import codecs
import http.client
import platform
import subprocess
import tempfile
from pathlib import Path
import ssl
import sys
import os
import io
import json
import math
import re
import secrets
import threading
import time
import wave
from urllib.parse import urlsplit

profiles = {}
lock = threading.Lock()


def configure(data):
    origin = data.get('origin')
    if not isinstance(origin, str) or not re.fullmatch(r'null|https://[^/\s]+|http://(?:localhost|127\.0\.0\.1):19372', origin):
        raise ValueError('请从轻剪打开设置')
    offline = data.get('offline') is True
    if offline:
        if not offline_ready():
            raise ValueError('未安装本地模型，请更新 QCut Recorder')
        u, model, key = None, 'Whisper Small', ''
    else:
        u, model, key = endpoint(data)
    token = secrets.token_urlsafe(32)
    with lock:
        if len(profiles) >= 16:
            profiles.pop(next(iter(profiles)))
        profiles[token] = (origin, u, model, key, time.monotonic()+3600)
    timer = threading.Timer(3600, forget, (token,))
    timer.daemon = True
    timer.start()
    if offline:
        return dict(token=token, model=model, host='本地离线', offline=True)
    return {'token':token, 'model':model, 'host':u.netloc}


def endpoint(data):
    url, model, key = [data.get(k) for k in ('url', 'model', 'key')]
    if not all(isinstance(s, str) and re.fullmatch(r'[\x21-\x7e]{1,2048}', s) for s in (url, model)):
        raise ValueError('请填写完整转写地址和模型')
    try:
        u = urlsplit(url)
        local = u.hostname in ('127.0.0.1', 'localhost', '::1')
        good = (u.hostname and u.username is None and u.password is None and not u.query and not u.fragment
                and u.path.startswith('/') and '\\' not in url and u.port != 0
                and (u.scheme == 'https' or (local and u.scheme == 'http')))
    except ValueError:
        good = False
    if not good or len(model)>120:
        raise ValueError('使用 HTTPS 完整接口地址或本机回环地址，不允许携带查询、账号和密码')
    if not isinstance(key,str) or not re.fullmatch(r'[\x21-\x7e]{0,2048}',key) or (not local and not key):
        raise ValueError('请检查 API Key，仅本机地址可留空')
    return u, model, key

# The executable and model are fixed by the signed application bundle.
runtime = Path(__file__).resolve().parents[1] / 'runtime'
engine = runtime / ('aarch64' if platform.machine() == 'arm64' else 'x86_64') / 'whisper-cli'
if os.name == 'nt':
    engine = runtime / 'whisper-cli.exe'
weights = runtime / 'ggml-small-q5_1.bin'
worker = threading.Lock()


def offline_ready():
    return engine.is_file() and os.access(engine, os.X_OK) and weights.is_file()


def decode_transcription(raw, duration):
    # whisper-cli -ml can split one UTF-8 character across two JSON strings.
    # Preserve the bytes until the next cue completes the character. Never
    # silently discard malformed bytes or feed JSON delimiters to the decoder.
    items = json.loads(raw.decode('utf-8', 'surrogateescape'))['transcription']
    decoder = codecs.getincrementaldecoder('utf-8')()
    rows = []
    for item in items:
        text = decoder.decode(item['text'].encode('utf-8', 'surrogateescape')).strip()
        start = max(0, item['offsets']['from']/1000)
        end = min(duration, item['offsets']['to']/1000)
        if text and end > start:
            rows.append(dict(start=start, end=end, text=text))
    decoder.decode(b'', final=True)
    return dict(segments=rows, text=''.join(r['text'] for r in rows))


def offline_transcribe(wav, language, prompt, duration):
    if not offline_ready():
        raise ValueError('请安装带离线字幕模型的 QCut Recorder')
    if not worker.acquire(blocking=False):
        raise ValueError('本地模型正在识别，请稍后重试')
    try:
        with tempfile.TemporaryDirectory(prefix='qcut-asr-') as folder:
            audio = Path(folder) / 'part.wav'
            audio.write_bytes(wav)
            args = [engine, '-ng', '-m', weights, '-l', language or 'auto', '-t', '4',
                    '-ml', '48', '-oj', '-of', Path(folder)/'result', '-f', audio]
            context = ('以下是简体中文字幕。' if language == 'zh' else '') + prompt
            if context:
                args.extend(['--prompt', context])
            subprocess.run(args, check=True, timeout=300, stdin=subprocess.DEVNULL,
                           creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return decode_transcription((Path(folder)/'result.json').read_bytes(), duration)
    except subprocess.TimeoutExpired:
        raise ValueError('本地识别超时，请缩短识别范围') from None
    except subprocess.CalledProcessError as error:
        raise ValueError(f'本地识别程序异常退出（{error.returncode}），请重试当前分段') from None
    except OSError as error:
        raise ValueError(f'无法运行本地识别或读写临时文件（系统错误 {error.errno}）') from None
    except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
        raise ValueError('本地字幕分段数据无效，请重试当前分段') from None
    finally:
        worker.release()




def forget(token):
    with lock:
        profiles.pop(token, None)


def transcribe(origin, token, wav, language='zh', prompt=''):
    with lock:
        profile = profiles.get(token)
    if not profile or profile[0]!=origin or profile[-1]<time.monotonic():
        raise ValueError('识别授权已过期，请重新配置')
    _, u, model, key, _ = profile
    if language not in ('zh','en','ja','ko','') or len(prompt)>240:
        raise ValueError('请检查语言与词表')
    try:
        with wave.open(io.BytesIO(wav)) as audio:
            duration = audio.getnframes()/audio.getframerate()
            if (audio.getnchannels(),audio.getsampwidth(),audio.getframerate())!=(1,2,16000):
                raise ValueError('仅接受单声道 16 kHz PCM')
    except (EOFError,wave.Error):
        raise ValueError('音频数据无效') from None
    if u is None:
        return offline_transcribe(wav, language, prompt, duration)
    boundary = secrets.token_hex(20)
    body = bytearray()
    for k,v in [('model',model),('response_format','verbose_json'),('language',language),('prompt',prompt)]:
        if v:
            body.extend(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    body.extend(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="part.wav"\r\nContent-Type: audio/wav\r\n\r\n'.encode())
    body.extend(wav)
    body.extend(f'\r\n--{boundary}--\r\n'.encode())
    headers={'Content-Type':'multipart/form-data; boundary='+boundary}
    if key:
        headers['Authorization']='Bearer '+key
    if u.scheme=='https':
        ctx=ssl.create_default_context()
        if sys.platform=='darwin' and os.path.isfile('/etc/ssl/cert.pem'):
            ctx.load_verify_locations('/etc/ssl/cert.pem')
        conn=http.client.HTTPSConnection(u.hostname,u.port,timeout=100,context=ctx)
    else:
        conn=http.client.HTTPConnection(u.hostname,u.port,timeout=100)
    try:
        conn.request('POST',u.path,body,headers)
        resp=conn.getresponse()
        if resp.status in (401,403):
            raise ValueError('鉴权失败，请重新配置 API Key 或检查模型权限')
        if resp.status==429:
            raise ValueError('服务限流，请稍后重试')
        if resp.status!=200:
            raise ValueError(f'识别服务返回 HTTP {resp.status}，请检查地址、模型及时间戳协议')
        try:
            result=json.loads(resp.read(4*1024**2))
            if not isinstance(result,dict) or 'error' in result:
                raise ValueError()
            rows=[]
            for s in result.get('segments') or []:
                a,b=float(s['start']),float(s['end'])
                if not (math.isfinite(a) and math.isfinite(b) and isinstance(s['text'],str)):
                    raise ValueError()
                rows.append({'start':a,'end':b,'text':s['text'].strip()})
            return {'segments':rows,'text':str(result.get('text',''))}
        except (TypeError,KeyError,ValueError,OverflowError):
            raise ValueError('识别响应无效，请检查返回格式') from None
    except (OSError,http.client.HTTPException):
        raise ValueError('无法确认识别结果，请检查服务端任务，避免重复计费') from None
    finally:
        conn.close()
