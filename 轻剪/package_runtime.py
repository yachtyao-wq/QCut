"""Build portable local recorder ZIPs. Inputs are pinned; no pip installation is needed."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tarfile
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent
CACHE = Path(sys.argv[1]) if len(sys.argv)>1 else ROOT / '.runtime-cache'
DEST = ROOT / 'downloads'
PYTHON = '3.14.11'
WIN = ('https://www.python.org/ftp/python/3.14.11/python-3.14.11-embed-amd64.zip',
       '52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964')
MAC = {
    'aarch64':'31560ea435133f1f81691492e56a84471e618ce242a835eb87e24c79c57c993c',
    'x86_64':'9e108fdb39f20ebcd1e618c3ece8d34e9b98731429e5f81729c867e94604b191',
}
FF = {
    'windows':('d9/07/73b19acba7237928a8199c5526d9370b842bf51db457c4cbe835d7d2b9cd','win_amd64',
               'c5d528e1daa9c17c71d7a600c31e1a0983ca739a20dd014159b2b7431b0b1ea7'),
    'aarch64':('dc/4d/6dd3d55215c69761ffcdd5042ac761cc8b70f2777f363e0e7850336523d0','macosx_12_0_arm64',
               '113f7c0b6ea4bbc67005ddb0d8b63ed27a35b01c13c79ea9c459442f627aa4f3'),
    'x86_64':('9a/ba/3fec33193ac1ac28eb1a096d753955fa1db6cb09affc9eb935f3f6abbb2f','macosx_10_13_x86_64',
              'f9cbd6416cf0238f0e94167d91b3326b22d4588eeae1fd788c2e7cac9fc0c7c5'),
}
WIN_START = r'''@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set "QJ_FFMPEG=%~dp0runtime\ffmpeg.exe"
"%~dp0runtime\python.exe" -B -u -X utf8 "%~dp0service\server.py" --runtime
if errorlevel 1 pause
'''
MAC_START = '''#!/bin/zsh
set -eu
cd "${0:A:h}"
arch=x86_64
if [[ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" == 1 ]]; then arch=aarch64; fi
export QJ_FFMPEG="$PWD/runtime/$arch/ffmpeg"
exec "$PWD/runtime/$arch/bin/python3.14" -Es -B -u service/server.py --runtime
'''


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda:f.read(1024*1024),b''):
            h.update(chunk)
    return h.hexdigest()


def fetch(name, url, sha):
    path = CACHE / name
    if not path.exists():
        subprocess.run(['curl','-fsSL','--retry','3','--max-time','600',url,'-o',str(path)],check=True)
    if digest(path)!=sha:
        raise ValueError('依赖文件校验失败 '+str(path))
    return path


def build(windows):
    folder = 'QCut-Windows' if windows else 'QCut-macOS'
    filename = 'qcut-windows-x64.zip' if windows else 'qcut-macos.zip'
    paths = []
    with ZipFile(DEST/(filename+'.tmp'),'w',ZIP_DEFLATED) as out:
        def add(name,data,execute=False):
            info = ZipInfo(folder+'/'+name)
            info.create_system = 3
            info.external_attr = (0o100755 if execute else 0o100644)<<16
            out.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=5)
        for name in ('server.py','recorder.py','pair.html','runtime_setup.py'):
            add('service/'+name,(ROOT/name).read_bytes())
        for label,action in [('Install','install'),('Uninstall','remove')]:
            if windows:
                script = WIN_START.replace('service\\server.py" --runtime','service\\runtime_setup.py" '+action)
                add(label+'-QCut.cmd',script.replace('\n','\r\n'))
            else:
                script = MAC_START.replace('service/server.py --runtime','service/runtime_setup.py '+action)
                add(label+'-QCut.command',script,True)
        for name in ['GPL-2.0.txt','GPL-3.0.txt']:
            add('licenses/'+name,(ROOT/'runtime-licenses'/name).read_bytes())
        if windows:
            start = 'Start-QCut.cmd'
            add(start,WIN_START.replace('\n','\r\n'))
            paths.append(WIN[0])
            with ZipFile(fetch('win.zip',*WIN)) as z:
                for name in z.namelist():
                    if name=='python314._pth':
                        add('runtime/'+name,'python314.zip\r\n.\r\n..\\service\r\n')
                    elif name!='python.cat':
                        add('runtime/'+name,z.read(name),name.endswith('.exe'))
        else:
            start = 'Start-QCut.command'
            add(start,MAC_START,True)
            for arch,sha in MAC.items():
                url = ('https://releases.astral.sh/github/python-build-standalone/releases/download/20261215/'
                       f'cpython-{PYTHON}%2B20261215-{arch}-apple-darwin-install_only_stripped.tar.gz')
                paths.append(url)
                with tarfile.open(fetch(arch+'.tar.gz',url,sha),'r:gz') as archive:
                    for item in archive:
                        name = item.name.removeprefix('python/')
                        if not item.isfile() or '/site-packages/' in name or '/ensurepip/' in name:
                            continue
                        if name in ('bin/python3.14','lib/libpython3.14.dylib') or name.startswith('lib/python3.14/'):
                            add('runtime/'+arch+'/'+name,archive.extractfile(item).read(),bool(item.mode&0o111))
        for arch in (['windows'] if windows else MAC):
            prefix,suffix,sha = FF[arch]
            name = 'imageio_ffmpeg-0.8.2-py3-none-'+suffix+'.whl'
            url = 'https://files.pythonhosted.org/packages/'+prefix+'/'+name
            paths.append(url)
            with ZipFile(fetch(name,url,sha)) as z:
                binary, = [f for f in z.namelist() if f.startswith('imageio_ffmpeg/binaries/ffmpeg-')]
                dest = 'runtime/ffmpeg.exe' if windows else 'runtime/'+arch+'/ffmpeg'
                add(dest,z.read(binary),True)
                paths.append(binary)
                if arch in ('windows','aarch64'):
                    add('licenses/imageio-ffmpeg-LICENSE',z.read('imageio_ffmpeg-0.8.2.dist-info/licenses/LICENSE'))
        add('使用说明.txt',f'''央视频轻剪 · 本机拉流录制环境

1. 将整个文件夹解压到本机固定位置，保留所有子目录。Mac 建议放在用户的「应用程序」目录。
2. 首次双击 {start.replace('Start','Install')}，为当前用户注册 qcut-recorder 协议并启动服务。
3. 返回网页，点击「开始录制」，按提示打开录制服务，核对网站来源后允许连接。
4. 服务窗口请保持开启。停止录制并等末段导入后，可在服务窗口按 Ctrl+C 退出。
5. 浏览器未能唤起时，双击 {start} 手动启动。移动目录后需再次运行安装脚本。

本机服务仅监听 127.0.0.1:19372。程序没有开发者签名，请确认下载来源后再运行。
双击 {start.replace('Start','Uninstall')} 移除自动唤起，再删除解压文件夹即可卸载。
工程和用户目录 Movies/轻剪录制 中的录制原件将保留。
''')
        add('licenses/SOURCES.txt','''QCut portable recorder
Python 3.14.11: https://www.python.org/downloads/release/python-31411/
https://github.com/astral-sh/python-build-standalone/releases/tag/20261215
FFmpeg (separate executable): https://ffmpeg.org/download.html
https://ffmpeg.org/releases/ffmpeg-9.0.tar.xz
https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz
Upstream binary selection: https://github.com/imageio/imageio-ffmpeg/tree/v0.8.2
https://pypi.org/project/imageio-ffmpeg/0.8.2/
Run the supplied ffmpeg with -version, -buildconf and -L for the exact configuration and license.
Unmodified upstream executables. Python search path configured for the local service.
'''+'\n'.join(paths)+'\n')
    path = DEST / filename
    os.replace(DEST/(filename+'.tmp'),path)
    print(filename,path.stat().st_size,digest(path),flush=True)
    return path


if __name__=='__main__':
    DEST.mkdir(exist_ok=True)
    CACHE.mkdir(parents=True,exist_ok=True)
    files = [build(True),build(False)]
    (DEST/'SHA256SUMS.txt').write_text(''.join(digest(f)+'  '+f.name+'\n' for f in files))
