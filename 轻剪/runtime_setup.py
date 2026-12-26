"""Opt-in per-user launcher for the portable QCut recorder. Never accepts stream URLs."""
from pathlib import Path
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent
SCHEME = 'qcut-recorder'
BUNDLE = 'cn.qcut.recorder.launcher'
APP = 'QCut Recorder.app'


def windows(remove):
    import winreg
    key = 'Software\\Classes\\' + SCHEME
    command = f'"{ROOT / "runtime/python.exe"}" -B -u -X utf8 "{Path(__file__).resolve()}" start'
    # No %1 or shell. URL text never becomes part of the command.
    if '%' in command:
        raise ValueError('请将解压目录移到路径中不含百分号的位置')
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as root:
            if winreg.QueryValueEx(root, 'QCutOwner')[0] != BUNDLE:
                raise ValueError('此协议已由其他程序注册')
            if remove and winreg.QueryValue(root, r'shell\open\command') != command:
                raise ValueError('请在当前注册的安装目录中卸载')
    except FileNotFoundError:
        if remove:
            return
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key):
                raise ValueError('此协议已由其他程序注册')
        except FileNotFoundError:
            pass
    if remove:
        for suffix in [r'\shell\open\command', r'\shell\open', r'\shell', '']:
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, key+suffix)
        return
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, key) as root:
        winreg.SetValueEx(root, 'QCutOwner', 0, winreg.REG_SZ, BUNDLE)
        winreg.SetValueEx(root, '', 0, winreg.REG_SZ, 'URL:QCut Recorder')
        winreg.SetValueEx(root, 'URL Protocol', 0, winreg.REG_SZ, '')
        with winreg.CreateKey(root, r'shell\open\command') as handler:
            winreg.SetValueEx(handler, '', 0, winreg.REG_SZ, command)


def make_app(target):
    script = f'''
on open location address
    if address is "{SCHEME}://start" or address is "{SCHEME}://start/" then
        set appPath to POSIX path of (path to me)
        set starter to (do shell script "/usr/bin/dirname " & quoted form of appPath) & "/Start-QCut.command"
        do shell script "/usr/bin/open " & quoted form of starter
    end if
end open location
on run
    return
end run
'''
    subprocess.run(['/usr/bin/osacompile','-o',str(target),'-e',script],check=True)
    info = target / 'Contents/Info.plist'
    fields = plistlib.loads(info.read_bytes())
    fields.update(CFBundleIdentifier=BUNDLE, LSUIElement=True,
                  CFBundleURLTypes=[{'CFBundleURLName':BUNDLE, 'CFBundleURLSchemes':[SCHEME],
                                     'CFBundleTypeRole':'Viewer'}])
    info.write_bytes(plistlib.dumps(fields))
    subprocess.run(['/usr/bin/codesign','--force','--sign','-',str(target)],check=True)


def mac(remove):
    target = ROOT / APP
    if target.is_symlink():
        raise ValueError('启动器路径异常')
    if target.exists():
        info = plistlib.loads((target / 'Contents/Info.plist').read_bytes())
        if info.get('CFBundleIdentifier') != BUNDLE:
            raise ValueError('同名应用已存在，请解压到新的目录')
    if remove:
        if target.exists():
            shutil.rmtree(target)
        return
    with tempfile.TemporaryDirectory(dir=ROOT) as directory:
        built = Path(directory) / APP
        make_app(built)
        if target.exists():
            target.rename(Path(directory) / 'previous.app')
        built.rename(target)
    # Opening the application once makes its URL type known to Launch Services.
    subprocess.run(['/usr/bin/open','-g','-W',str(target)],check=True)


def main(action):
    if action not in ('install','remove','start'):
        raise ValueError('未知操作')
    if action != 'remove':
        arch = 'aarch64' if sys.platform=='darwin' and os.uname().machine=='arm64' else 'x86_64'
        ffmpeg = ROOT / 'runtime' / ('ffmpeg.exe' if os.name=='nt' else arch+'/ffmpeg')
        if not (ROOT/'service/server.py').is_file() or not (ROOT/'service/pair.html').is_file():
            raise ValueError('服务不完整，请完整解压下载包')
        subprocess.run([str(ffmpeg),'-version'],stdout=subprocess.DEVNULL,timeout=8,check=True)
        os.environ['QJ_FFMPEG'] = str(ffmpeg)
    if action != 'start':
        if os.name=='nt':
            windows(action=='remove')
        elif sys.platform=='darwin':
            mac(action=='remove')
        else:
            raise ValueError('自动启动支持 Windows 和 macOS')
        if action=='remove':
            print('已移除自动唤起功能。录制文件和工程已保留。')
            return
        print('已安装自动唤起功能。请保留此目录，后续可从网页直接启动。',flush=True)
    import runpy
    sys.argv = [str(ROOT/'service/server.py'), '--runtime']
    runpy.run_path(sys.argv[0],run_name='__main__')


if __name__ == '__main__':
    try:
        main(sys.argv[1])
    except (ValueError, OSError, subprocess.SubprocessError, ImportError) as error:
        sys.exit('操作失败，请检查解压目录、运行权限和 FFmpeg。可双击 Start-QCut 手动启动。\n'+str(error))
