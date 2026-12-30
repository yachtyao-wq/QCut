"""Check the shipped payloads without installing or registering a protocol."""
from hashlib import sha256
import os
from pathlib import Path
import platform
import plistlib
import re
import struct
from subprocess import run
from tempfile import TemporaryDirectory
from zipfile import ZipFile

root = Path(__file__).resolve().parents[1]
downloads = root / 'downloads'
win = downloads / 'qcut-windows-x64.exe'
mac = downloads / 'qcut-macos.pkg'


def check_service(resources):
    for name in ['server.py', 'recorder.py', 'pair.html', 'speech.py', 'speech.html', 'monitor.html']:
        assert (resources/'service'/name).read_bytes() == (root/name).read_bytes()
    assert (resources/'licenses/SOURCES.txt').is_file()


def check():
    paths = [win, mac, win.with_suffix('.zip'), mac.with_suffix('.zip')]
    hashes = {p.name:sha256(p.read_bytes()).hexdigest() for p in paths}
    lines = (downloads/'SHA256SUMS.txt').read_text().splitlines()
    assert hashes == {name:sha for sha,name in (line.split() for line in lines)}
    for page in ['index.html','live.js','transcription.js']:
        text = (root/page).read_text()
        for path in [win,mac]:
            assert 'https://github.com/yachtyao-wq/QCut/releases/latest/download/'+path.name in text
    for path in [win,mac]:
        with ZipFile(path.with_suffix('.zip')) as archive:
            assert archive.namelist() == [path.name]
            assert sha256(archive.read(path.name)).hexdigest() == hashes[path.name]
    with TemporaryDirectory() as tmp:
        winroot = Path(tmp)/'win'
        run(['7z','x','-o'+str(winroot),win],check=True,capture_output=True)
        check_service(winroot)
        assert sha256((winroot/'runtime/ggml-small-q5_1.bin').read_bytes()).hexdigest() == (
            'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb')
        for path in ('QCutRecorder.exe','runtime/python.exe','runtime/ffmpeg.exe','runtime/whisper-cli.exe','Uninstall.exe'):
            with (winroot/path).open('rb') as f:
                assert f.read(2)==b'MZ'
        assert '..\\service' in (winroot/'runtime/python314._pth').read_text().splitlines()
        run(['installer','-showChoicesXML','-pkg',mac,'-target','/'],check=True,capture_output=True)
        expanded = Path(tmp)/'expanded'
        run(['pkgutil','--expand-full',mac,expanded],check=True)
        pkg = expanded/'recorder.pkg'
        for name in ['preinstall','postinstall']:
            path = pkg/'Scripts'/name
            assert path.read_bytes() == (root/'installer'/name).read_bytes()
            assert os.access(path,os.X_OK)
            run(['/bin/sh','-n',path],check=True)
            # sh -n cannot catch a missing system executable in a valid script.
            for command in re.findall(r'/(?:usr/)?(?:s?bin)/[a-z0-9_-]+',path.read_text()):
                if command.startswith('/bin/python'):
                    continue  # Relative to the installed runtime.
                assert os.access(command, os.X_OK), command
        app = pkg/'Payload/Applications/QCut Recorder.app'
        run(['codesign','--verify','--deep','--strict',app],check=True)
        info = plistlib.loads((app/'Contents/Info.plist').read_bytes())
        # NSIS embeds VS_FIXEDFILEINFO in the installer stub.
        with win.open('rb') as f:
            stub = f.read(65536)
        pos = stub.index(struct.pack('<I',0xFEEF04BD))
        high,low = struct.unpack_from('<II',stub,pos+8)
        version = f'{high >> 16}.{high & 65535}.{low >> 16}'
        assert info['CFBundleVersion']==info['CFBundleShortVersionString']==version
        assert f"VERSION = '{version}'" in (root/'package_runtime.py').read_text()
        assert f'id="homeVersion">v{version}</span>' in (root/'index.html').read_text()
        assert info['CFBundleURLTypes'][0]['CFBundleURLSchemes']==['qcut-recorder']
        archs = run(['lipo','-archs',app/'Contents/MacOS/QCut Recorder'],
                    capture_output=True,text=True,check=True).stdout.split()
        assert set(archs) == {'arm64','x86_64'}
        resources = app/'Contents/Resources'
        check_service(resources)
        assert sha256((resources/'runtime/ggml-small-q5_1.bin').read_bytes()).hexdigest() == (
            'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb')
        for arch in ('aarch64','x86_64'):
            runtime = resources/'runtime'/arch
            for name in ['bin/python3.14','ffmpeg','whisper-cli']:
                assert os.access(runtime/name,os.X_OK)
            for module in ['math','pyexpat']:
                assert list((runtime/'lib/python3.14/lib-dynload').glob(module+'.*.so'))
        runtime = resources/'runtime'/('aarch64' if platform.machine()=='arm64' else 'x86_64')
        cmd = [runtime/'bin/python3.14','-Es','-B',resources/'service/server.py',
               '--runtime','--installed','--check-install']
        run(cmd,env=dict(os.environ,QJ_FFMPEG=str(runtime/'ffmpeg')),check=True,timeout=15)
        result = run(cmd,env=dict(os.environ,QJ_FFMPEG=str(runtime/'missing')),capture_output=True,timeout=15)
        assert result.returncode != 0 and '录制组件检查失败' in result.stderr.decode()
    print('安装文件、旧链接兼容包、服务源码、双架构启动器及本机 FFmpeg 正反向检查通过')


if __name__ == '__main__':
    check()
