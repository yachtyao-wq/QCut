"""Exercise the shipped preinstall logic against disposable processes only."""
from pathlib import Path
from subprocess import Popen, run
from tempfile import TemporaryDirectory
from time import sleep
import shutil

root = Path(__file__).resolve().parents[1]
with TemporaryDirectory() as tmp:
    folder = Path(tmp).resolve()
    bundle = folder/'Test QCut/Contents'
    script = (root/'installer/preinstall').read_text()
    target = '/Applications/QCut Recorder.app/Contents'
    assert script.count(target) == 1
    script = script.replace(target, str(bundle))
    # Never query the real service.
    script = script.replace('/usr/bin/curl', '/usr/bin/false')
    children = []
    run(['clang','-x','c','-','-o',folder/'worker'],input='#include <unistd.h>\nint main(void) {sleep(60);}', text=True,check=True)
    def spawn(path):
        path.parent.mkdir(parents=True,exist_ok=True)
        if not path.exists():
            shutil.copy(folder/'worker',path)
        child = Popen([path,'60'])
        children.append(child)
        sleep(0.05)
        assert child.poll() is None
        return child
    def upgrade(volume='/', success=True, body=script):
        result = run(['/bin/sh','-s','--','test.pkg','/',volume],input=body,
                     text=True,capture_output=True,timeout=20)
        assert result.returncode == (0 if success else 1), result
    try:
        other = spawn(folder/'other/QCut Recorder')
        upgrade()
        app = spawn(bundle/'MacOS/QCut Recorder')
        runtime = bundle/'Resources/runtime'
        server = spawn(runtime/'aarch64/bin/python3.14')
        upgrade('/Volumes/External')
        for worker in ('aarch64/ffmpeg','x86_64/whisper-cli'):
            process = spawn(runtime/worker)
            upgrade(success=False)
            assert all(p.poll() is None for p in (app,server,process))
            process.terminate()
            process.wait()
        upgrade()
        assert app.wait(2) == server.wait(2) == -15
        orphan = spawn(runtime/'x86_64/bin/python3.14')
        monitor = bundle/'Resources/service/monitor.html'
        monitor.parent.mkdir()
        monitor.touch()
        upgrade(success=False)
        for state in ('true','false'):
            stub = """printf '{"active":%s}'""" % state
            if state == 'true':
                upgrade(success=False, body=script.replace('/usr/bin/false',stub))
                assert orphan.poll() is None
            else:
                upgrade(body=script.replace('/usr/bin/false',stub))
        assert orphan.wait(2) == -15
        assert other.poll() is None
        print('通过空闲升级、外置卷、录制/转写保护、重连、状态未知、残留服务及同名程序隔离测试')
    finally:
        for child in children:
            if child.poll() is None:
                child.terminate()
            child.wait()
