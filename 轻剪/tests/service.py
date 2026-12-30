"""Exercise reconnect, late recovery, authorization and transcription without external traffic."""
import io
import json
import os
import sys
import tempfile
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import recorder
import speech


def until(fn):
    limit = time.monotonic()+8
    while not fn():
        if time.monotonic() > limit:
            raise AssertionError('timeout')
        time.sleep(.03)


def capture(folder):
    # A controlled subprocess emits one finalized file, then loses the source.
    script = folder/'source.py'
    script.write_text("""import sys,time,pathlib
p=pathlib.Path(sys.argv[-1].replace('%06d','000000'))
p.write_bytes(b'0'*1024)
print(p.name,flush=True)
""")
    def args(exe,url,seconds,transcode,prefix):
        return [sys.executable, str(script), prefix+'-%06d.mp4']
    with patch.object(recorder,'ROOT',folder),patch.object(recorder,'arguments',args),patch.object(recorder,'ffmpeg_path',lambda:sys.executable):
        start={'action':'start','session':'a'*32,'url':'rtmp://test.invalid/test','seconds':1,'managed':30}
        result=recorder.dispatch(start)
        r=recorder.sessions[start["session"]]
        until(lambda:r.retry_at)
        assert len(r.files)==1
        recorder.dispatch({'action':'retry','session':r.session})
        until(lambda:r.retry_at and len(r.files)==2)
        assert r.files[0]!=r.files[1] and r.managed==30 and recorder.monitor()['active']
        recorder.monitor(True)
        until(lambda:r.closed)
        assert r.batch==2
        assert r.session not in (r.folder/'segments.jsonl').read_text()
        recorder.sessions.clear()
        params=dict(session=r.session,folder=result['takeFolder'])
        (r.folder/'unfinished.mp4').write_bytes(b'partial')
        assert recorder.dispatch(dict(params,action='status'))['count']==2
        assert recorder.dispatch(dict(params,action='segment',index=1))==r.files[1]
        try:
            recorder.recover('b'*32,params['folder'])
            raise AssertionError('wrong session')
        except ValueError:
            pass
        r.files[1].write_bytes(b'short')
        try:
            recorder.recover(r.session,params['folder'])
            raise AssertionError('truncated')
        except ValueError:
            pass


def simultaneous(folder):
    script = folder/'waiting.py'
    script.write_text('''import pathlib,signal,sys,time
# Shell background jobs may inherit an ignored interrupt. Emulate FFmpeg.
signal.signal(signal.SIGINT, lambda *_: sys.exit(0))
p=pathlib.Path(sys.argv[-1].replace('%06d','000000'))
p.write_bytes(b'0'*1024)
print(p.name,flush=True)
if sys.platform=='win32':
    sys.stdin.readline()
else:
    time.sleep(30)
''')
    def args(exe,url,seconds,transcode,prefix):
        return [sys.executable,str(script),prefix+'-%06d.mp4']
    def begin(i):
        return recorder.dispatch(dict(action='start', session=str(i)*32, seconds=1,
                                      target='V'+str(i),url='rtmp://test.invalid/'+str(i)))
    with patch.object(recorder,'ROOT',folder),patch.object(recorder,'arguments',args),patch.object(recorder,'ffmpeg_path',lambda:sys.executable):
        try:
            assert recorder.dispatch({'action':'check'})['maxStreams']==3
            rows=[begin(i) for i in (1,2,3)]
            until(lambda:recorder.monitor()['count']==3)
            assert len(set(r['takeFolder'] for r in rows))==3
            try:
                begin(4)
                raise AssertionError('fourth stream accepted')
            except ValueError as error:
                assert '三路' in str(error)
            recorder.monitor(True,rows[1]['takeFolder'])
            until(lambda:len(recorder.monitor()['streams'])==2)
            assert {s['target'] for s in recorder.monitor()['streams']}=={'V1','V3'}
            begin(4)
            until(lambda:recorder.monitor()['count']==3)
            item=recorder.dispatch(dict(action='segment',session='2'*32,folder=rows[1]['takeFolder'],index=0))
            assert item.parent.name==rows[1]['takeFolder']
        finally:
            recorder.monitor(True)
            until(lambda:not recorder.monitor()['active'])
            recorder.sessions.clear()


def recognize():
    class Local(BaseHTTPRequestHandler):
        def log_message(self,*a):
            pass

        def do_POST(self):
            data=self.rfile.read(int(self.headers['Content-Length']))
            assert self.headers['Authorization']=='Bearer dummy'
            assert b'RIFF' in data and b'verbose_json' in data
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps({'segments':[{'start':.2,'end':.9,'text':'测 试'}]}).encode())

    with HTTPServer(('127.0.0.1',0),Local) as server:
        threading.Thread(target=server.handle_request,daemon=True).start()
        config={'origin':'null','url':'http://127.0.0.1:%d/v1/audio/transcriptions'%server.server_port,
                'model':'test','key':'dummy'}
        profile=speech.configure(config)
        assert 'dummy' not in str(profile)
        buf=io.BytesIO()
        with wave.open(buf,'wb') as f:
            f.setparams((1,2,16000,0,'NONE','NONE'))
            f.writeframes(bytes(32000))
        try:
            speech.transcribe('https://wrong.invalid',profile['token'],buf.getvalue())
            raise AssertionError('wrong origin')
        except ValueError:
            pass
        result=speech.transcribe('null',profile['token'],buf.getvalue())
        assert result['segments'][0]['text']=='测 试'
        speech.forget(profile['token'])
        for url in ['http://external.invalid/api','https://key@external.invalid/api','https://example.invalid/api?secret=test']:
            try:
                speech.configure(dict(config,url=url))
                raise AssertionError('rejected endpoint expected')
            except ValueError:
                pass


def split_character():
    # Reproduce whisper.cpp -ml byte boundaries without depending on a model.
    def output(parts):
        rows = [{'offsets': {'from': i*1000, 'to': (i+1)*1000}, 'text': value.decode('utf8','surrogateescape')}
                for i,value in enumerate(parts)]
        return json.dumps({'transcription': rows}, ensure_ascii=False).encode('utf8','surrogateescape')
    for char in ('刘', 'あ', 'é', '𠮷'):
        data = char.encode('utf8')
        for offset in range(1, len(data)):
            raw = output([b'A'+data[:offset], data[offset:]+b'B'])
            result = speech.decode_transcription(raw, 1.9)
            assert result['text'] == 'A'+char+'B'
            assert result['segments'][1] == dict(start=1, end=1.9, text=char+'B')
    for invalid in ([b'bad\xff'], [b'\xe5\x88'], [b'\xe5',b'x']):
        try:
            speech.decode_transcription(output(invalid), 2)
        except UnicodeDecodeError:
            continue
        raise AssertionError('Unrecoverable corruption must not be silently discarded')


if __name__=='__main__':
    with tempfile.TemporaryDirectory() as tmp:
        capture(Path(tmp))
        simultaneous(Path(tmp))
    recognize()
    split_character()
    print('断流重连、主动停止、清单恢复、异常分段隔离、转写鉴权与本机接口通过')

