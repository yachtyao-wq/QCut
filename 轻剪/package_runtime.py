"""Build native QCut recorder installers on macOS with Xcode CLT, NSIS and Pillow."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tarfile
from zipfile import ZipFile, ZIP_STORED
import plistlib
import shutil
import tempfile
import xml.etree.ElementTree as ET
from PIL import Image, ImageDraw

VERSION = '2.2.2'
SRC = Path(__file__).resolve().parent / 'installer'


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


# Optional offline seed: only reuse the exact prior release's runtime and licenses.
SEEDS = {
    'qcut-macos.zip': '6c355e34178be380eacbbc79c11afb7ca3bcd656c85af4cc0a2eae6c82d25bb0',
    'qcut-windows-x64.zip': 'fbae6918119d4f396efe8207a35b57041716fbe1fb8f1a1417eed8142bb38cb9',
}


SERVICE_FILES = ('server.py', 'recorder.py', 'pair.html', 'speech.py', 'speech.html', 'monitor.html')

def payload(root, windows):
    def add(name, data, execute=False):
        path = root / name
        if not path.resolve().is_relative_to(root.resolve()):
            raise ValueError(name)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data.encode() if isinstance(data, str) else data)
        path.chmod(0o755 if execute else 0o644)
    for name in SERVICE_FILES:
        add('service/'+name, (ROOT/name).read_bytes())
    seed = CACHE / ('qcut-windows-x64.zip' if windows else 'qcut-macos.zip')
    if seed.is_file() and digest(seed) == SEEDS[seed.name]:
        with ZipFile(seed) as z:
            for entry in z.infolist():
                name = entry.filename.partition('/')[2]
                if name.startswith(('runtime/', 'licenses/')):
                    add(name, z.read(entry), bool((entry.external_attr >> 16) & 0o111))
        return
    paths = []
    for name in ['GPL-2.0.txt','GPL-3.0.txt']:
        add('licenses/'+name,(ROOT/'runtime-licenses'/name).read_bytes())
    if windows:
        paths.append(WIN[0])
        with ZipFile(fetch('win.zip',*WIN)) as z:
            for name in z.namelist():
                if name=='python314._pth':
                    add('runtime/'+name,'python314.zip\r\n.\r\n..\\service\r\n')
                elif name!='python.cat':
                    add('runtime/'+name,z.read(name),name.endswith('.exe'))
    else:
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
    add('licenses/SOURCES.txt','''QCut recorder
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


def runtime_files(tmp, data, windows):
    # Reuse only the verified published runtimes, never old service code.
    seed = os.getenv('QJ_WIN_SEED' if windows else 'QJ_MAC_SEED')
    if not seed:
        payload(data, windows)
        bundle_asr(data, windows)
        return
    seed = Path(seed).resolve()
    expected = ('f917dc147b3e986de7da5a86a9236f0742b366dbde37bf5842b7789aa9388027' if windows else
                'b0b5659d90e24d8b63e1d5d55c2aad664a3da82bb972b4ba2efe56d9e8d94c11')
    if digest(seed) != expected:
        raise ValueError('需要官方 2.2.0 版安装包')
    expanded = tmp/('seed-win' if windows else 'seed-mac')
    if windows:
        subprocess.run(['7z','x','-o'+str(expanded),seed,'runtime/*','licenses/*'],check=True)
        resources = expanded
    else:
        subprocess.run(['pkgutil','--expand-full',seed,expanded],check=True)
        resources = expanded/'recorder.pkg/Payload/Applications/QCut Recorder.app/Contents/Resources'
    data.mkdir()
    for name in ('runtime', 'licenses'):
        shutil.move(resources/name, data/name)
    (data/'service').mkdir()
    for name in SERVICE_FILES:
        shutil.copyfile(ROOT/name, data/'service'/name)


def windows_tray(tmp, root):
    # Different shapes keep status legible even without colour at 16 px.
    with (tmp/'tray.rc').open('w') as rc:
        print('1 ICON "QCut.ico"', file=rc)
        for i, color in enumerate(['#687383','#1675c9','#09855f','#b77500','#d33335']):
            icon = Image.new('RGBA', (64,64))
            draw = ImageDraw.Draw(icon)
            draw.ellipse((2,2,61,61),fill=color,outline='white',width=4)
            if i == 0:
                draw.rectangle((20,20,43,43),fill='white')
            elif i == 2:
                draw.polygon([(23,15),(23,49),(49,32)],fill='white')
            elif i == 4:
                draw.line((32,14,32,35),fill='white',width=8)
                draw.ellipse((28,41,36,49),fill='white')
            else:
                draw.line((32,14,32,32,45,39),fill='white',width=6)
            icon.save(tmp/f'state{i}.ico', sizes=[(16,16),(24,24),(32,32),(48,48)])
            print(f'{101+i} ICON "state{i}.ico"',file=rc)
    zig = os.getenv('QJ_ZIG')
    if zig:
        subprocess.run([zig,'rc','/fo','tray.res','tray.rc'],cwd=tmp,check=True)
        cmd = [zig,'cc','-target','x86_64-windows-gnu','-Wl,--subsystem,windows','tray.res']
        shutil.copyfile(Path(zig).resolve().parent/'LICENSE',root/'licenses/zig-LICENSE')
    else:
        subprocess.run(['x86_64-w64-mingw32-windres','tray.rc','tray.o'],cwd=tmp,check=True)
        cmd = ['x86_64-w64-mingw32-clang','-mwindows','tray.o']
    subprocess.run(cmd+['-Os','-Wall','-municode',SRC/'Recorder.c','-luser32','-lshell32',
                        '-lwinhttp','-o',root/'QCutRecorder.exe'],cwd=tmp,check=True)


def windows(tmp):
    root = tmp/'payload'
    runtime_files(tmp, root, True)
    Image.open(ROOT/'assets/yangshipin.png').convert('RGBA').save(
        tmp/'QCut.ico', sizes=[(16,16), (32,32), (48,48)])
    windows_tray(tmp, root)
    shutil.copy(SRC/'windows.nsi', tmp)
    with (tmp/'remove-files.nsh').open('w') as out:
        for path in sorted(root.rglob('*'), reverse=True):
            rel = str(path.relative_to(root)).replace('/', chr(92))
            if rel != r'runtime\python.exe':
                print(('RMDir' if path.is_dir() else 'Delete')+' "$INSTDIR\\'+rel+'"', file=out)
    subprocess.run(['makensis','-V2','-DVERSION='+VERSION,'windows.nsi'],cwd=tmp,check=True)
    return tmp/'qcut-windows-x64.exe'


def bundle_asr(data, windows=False):
    """Compile a CPU-only CLI with no separately installed runtime."""
    model = fetch('small.bin',
        'https://huggingface.co/ggerganov/whisper.cpp/resolve/c521a4b02f422512d734391fdf08bb08c0862f68/ggml-small-q5_1.bin',
        'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb')
    archive = fetch('whisper.tar.gz','https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v1.8.3',
                    '870ba21409cdf66697dc4db15ebdb13bc67037d76c7cc63756c81471d8f1731a')
    license_file = fetch('whisper-model-LICENSE','https://raw.githubusercontent.com/openai/whisper/main/LICENSE',
                         'b5d65a59060e68c4ff940e1eddfa6f94b2d68fdf58ed7f4dd57721c997e35e9d')
    shutil.copyfile(model, data/'runtime/ggml-small-q5_1.bin')
    shutil.copyfile(license_file, data/'licenses/whisper-model-LICENSE')
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(['tar','-xzf',archive,'-C',tmp],check=True)
        src = Path(tmp)/'whisper.cpp-1.8.3'
        shutil.copyfile(src/'LICENSE', data/'licenses/whisper.cpp-LICENSE')
        targets = [('x86_64','')] if windows else [('arm64','aarch64'),('x86_64','x86_64')]
        for arch, folder in targets:
            build = Path(tmp)/arch
            if windows:
                # Use UTF-8 for Chinese user paths and vocabulary on Windows.
                cli = src/'examples/cli'
                shutil.copyfile(SRC/'whisper.manifest',cli/'whisper.manifest')
                (cli/'utf8.rc').write_text('1 24 "whisper.manifest"\n')
                with (cli/'CMakeLists.txt').open('a') as cm:
                    cm.write('\ntarget_sources(whisper-cli PRIVATE utf8.rc)\n')
                with (src/'examples/common.cpp').open() as f:
                    common = f.read()
                (src/'examples/common.cpp').write_text('#include <algorithm>\n'+common)
                shutil.copyfile(Path(shutil.which('x86_64-w64-mingw32-clang')).parents[1]/'LICENSE.TXT',
                                data/'licenses/llvm-mingw-LICENSE.txt')
                target = ['-DCMAKE_SYSTEM_NAME=Windows','-DCMAKE_SYSTEM_PROCESSOR=x86_64',
                          '-DCMAKE_C_COMPILER=x86_64-w64-mingw32-clang',
                          '-DCMAKE_CXX_COMPILER=x86_64-w64-mingw32-clang++',
                          '-DCMAKE_RC_COMPILER=x86_64-w64-mingw32-windres',
                          '-DCMAKE_EXE_LINKER_FLAGS=-static']
            else:
                target = ['-DCMAKE_OSX_ARCHITECTURES='+arch,'-DCMAKE_SYSTEM_NAME=Darwin',
                          '-DCMAKE_SYSTEM_PROCESSOR='+arch,'-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0']
            subprocess.run(['cmake','-S',src,'-B',build,*target,'-DCMAKE_BUILD_TYPE=Release',
                            '-DBUILD_SHARED_LIBS=OFF','-DGGML_NATIVE=OFF','-DGGML_METAL=OFF',
                            '-DGGML_OPENMP=OFF','-DGGML_BLAS=OFF','-DWHISPER_BUILD_TESTS=OFF',
                            '-DGGML_AVX2=OFF','-DGGML_FMA=OFF','-DGGML_F16C=OFF','-DGGML_AVX=OFF'],check=True)
            subprocess.run(['cmake','--build',build,'-j','6','--target','whisper-cli'],check=True)
            binary = 'whisper-cli.exe' if windows else 'whisper-cli'
            shutil.copy(build/'bin'/binary, data/'runtime'/folder/binary)
    with (data/'licenses/SOURCES.txt').open('a') as f:
        print('whisper.cpp v1.8.3 https://github.com/ggml-org/whisper.cpp/tree/v1.8.3',file=f)
        print('Whisper Small Q5_1 https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-small-q5_1.bin',file=f)


def mac(tmp):
    app = tmp/'root/Applications/QCut Recorder.app'
    contents = app/'Contents'
    data = contents/'Resources'
    bin_dir = contents/'MacOS'
    bin_dir.mkdir(parents=True)
    runtime_files(tmp, data, False)
    logo = Image.open(ROOT/'assets/yangshipin.png').convert('RGBA')
    logo.resize((1024,1024), Image.LANCZOS).save(data/'QCut.icns')
    binary = bin_dir/'QCut Recorder'
    subprocess.run(['clang','-arch','arm64','-arch','x86_64','-mmacosx-version-min=12.0',
                    '-fobjc-arc','-O2','-framework','Cocoa',SRC/'Recorder.m','-o',binary],check=True)
    bundle = 'cn.qcut.recorder.launcher'
    info = dict(CFBundleIdentifier=bundle, CFBundleName='QCut Recorder', CFBundleIconFile='QCut.icns',
                CFBundlePackageType='APPL', CFBundleExecutable=binary.name, LSUIElement=True,
                LSMinimumSystemVersion='12.0', CFBundleShortVersionString=VERSION,
                CFBundleVersion=VERSION, CFBundleInfoDictionaryVersion='6.0',
                CFBundleURLTypes=[dict(CFBundleURLName=bundle, CFBundleURLSchemes=['qcut-recorder'],
                                       CFBundleTypeRole='Viewer')])
    (contents/'Info.plist').write_bytes(plistlib.dumps(info))
    identity = os.getenv('QJ_APP_IDENTITY')
    installer = os.getenv('QJ_INSTALLER_IDENTITY')
    profile = os.getenv('QJ_NOTARY_PROFILE')
    if any((identity,installer,profile)) and not all((identity,installer,profile)):
        raise ValueError('正式发布需要应用签名、安装包签名和公证配置')
    sign = ['codesign','--force','--sign',identity or '-']
    if identity:
        sign += ['--timestamp','--options','runtime']
        for path in sorted((data/'runtime').rglob('*')):
            if path.name in ('python3.14','ffmpeg','whisper-cli') or path.suffix in ('.so','.dylib'):
                if path.is_file():
                    subprocess.run(sign+[path],check=True)
    subprocess.run(sign+[app],check=True)
    subprocess.run(['codesign','--verify','--deep','--strict',app],check=True)
    scripts = tmp/'scripts'
    scripts.mkdir()
    for name in ('preinstall','postinstall'):
        shutil.copy(SRC/name, scripts)
        (scripts/name).chmod(0o755)
    component = tmp/'components.plist'
    component.write_bytes(plistlib.dumps([dict(RootRelativeBundlePath=str(app.relative_to(tmp/'root')),
                BundleIsRelocatable=False, BundleIsVersionChecked=True, BundleOverwriteAction='upgrade',
                BundleHasStrictIdentifier=True)]))
    subprocess.run(['pkgbuild','--root','root','--component-plist',component,'--scripts',scripts,
                    '--ownership','recommended','--install-location','/','--identifier','cn.qcut.recorder.pkg',
                    '--version',VERSION,'recorder.pkg'],check=True,cwd=tmp)
    subprocess.run(['productbuild','--synthesize','--package','recorder.pkg','distribution.xml'],cwd=tmp,check=True)
    xml = ET.parse(tmp/'distribution.xml')
    dist = xml.getroot()
    dist.find('options').set('hostArchitectures','arm64,x86_64')
    ET.SubElement(dist,'title').text='央视频轻剪 · 拉流录制与离线字幕'
    ET.SubElement(dist,'domains',enable_anywhere='false',enable_currentUserHome='false',enable_localSystem='true')
    os_version = ET.SubElement(ET.SubElement(dist,'volume-check'),'allowed-os-versions')
    ET.SubElement(os_version,'os-version',min='12.0')
    resources = tmp/'pages'
    resources.mkdir()
    for tag, text in [
        ('welcome','安装 QCut Recorder 到“应用程序”，用于央视频轻剪本机拉流录制与自动字幕。包含 Python、FFmpeg、whisper.cpp 和 Whisper Small 多语言模型。离线识别无需密钥，音频留在本机。安装完成后会尝试为当前登录用户启动服务。\n\n升级时将自动关闭空闲的旧版轻剪服务。请先停止录制，等分段导入和字幕识别完成后再继续。安装不会删除工程和录制文件。'),
        ('conclusion','请返回新版央视频轻剪，在“字幕 → 自动识别”选择“本地离线识别”。如需拉流，点击“开始录制”或“重试连接”，核对网站来源后允许连接。\n\n菜单栏“轻剪”会显示运行状态。点击可启动或停止后台服务，选择“退出轻剪后台程序”可移除菜单。若菜单未显示，请从“应用程序”打开 QCut Recorder。')]:
        (resources/(tag+'.txt')).write_text(text,encoding='utf-8-sig')
        ET.SubElement(dist,tag,file=tag+'.txt', **{'mime-type':'text/plain'})
    xml.write(tmp/'distribution.xml',encoding='utf-8',xml_declaration=True)
    pkg = tmp/'qcut-macos.pkg'
    subprocess.run(['productbuild','--distribution','distribution.xml','--package-path','.',
                    '--resources',resources]+(['--sign',installer,'--timestamp'] if installer else [])+[pkg],
                   cwd=tmp,check=True)
    if profile:
        subprocess.run(['xcrun','notarytool','submit',pkg,'--keychain-profile',profile,'--wait'],check=True)
        subprocess.run(['xcrun','stapler','staple',pkg],check=True)
        subprocess.run(['spctl','--assess','--type','install',pkg],check=True)
    return pkg


if __name__=='__main__':
    DEST.mkdir(exist_ok=True)
    CACHE.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=DEST) as temp:
        folder = Path(temp)
        # Always stage both platforms before replacing either release.
        files = [windows(folder),mac(folder)]
        # Bookmarked ZIP URLs return a single native installer, never a raw runtime.
        for path in files.copy():
            archive = path.with_suffix('.zip')
            with ZipFile(archive,'w',ZIP_STORED) as z:
                z.write(path,path.name)
            files.append(archive)
        manifest = folder/'SHA256SUMS.txt'
        mac_manifest = folder/'SHA256SUMS-macos.txt'
        lines = {f.name:digest(f)+'  '+f.name+'\n' for f in files}
        manifest.write_text(''.join(lines.values()))
        mac_manifest.write_text(''.join(line for name,line in lines.items() if name.startswith('qcut-macos.')))
        for path in files+[mac_manifest,manifest]:
            print(path.name, path.stat().st_size, digest(path), flush=True)
            path.chmod(0o644)
            path.replace(DEST/path.name)
