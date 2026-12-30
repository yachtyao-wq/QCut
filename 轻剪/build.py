"""Bundle the editor, sample videos and notices in a single offline HTML file."""
import base64
import json
import argparse
from pathlib import Path

root = Path(__file__).resolve().parent
def read(path):
    return (root / path).read_text(encoding="utf-8")

def build(local_installers=False):
    html = read("index.html").replace(
        '<link rel="stylesheet" href="style.css">',
        "<style>" + read("style.css") + "</style>"
    )
    for image in ('assets/yangshipin.png', 'assets/macos-pkg-blocked.png'):
        encoded = base64.b64encode((root / image).read_bytes()).decode('ascii')
        html = html.replace(image, 'data:image/png;base64,' + encoded)
    media = {item.name: base64.b64encode(item.read_bytes()).decode("ascii")
             for item in sorted((root / "assets").iterdir())
             if item.suffix in (".jpg", ".mp4")}
    bundle = """<script>
window.bundled = {};
for (const [key,data] of Object.entries(""" + json.dumps(media) + """)) {
  const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
  const type = key.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg';
  window.bundled[key] = URL.createObjectURL(new Blob([bytes], {type}));
}
</script>"""
    html = html.replace("<script>if (location.protocol === 'file:') location.replace('央视频轻剪.html')</script>", "")
    html = html.replace(
        '<script src="vendor/icons.js">',bundle+'\n<script src="vendor/icons.js">')
    for script in ("vendor/icons.js", "vendor/mp4-muxer.js", "vendor/webm-muxer.js", "app.js", "vendor/clip-reader.js", "formats.js", "export.js", "waveforms.js", "library.js", "selection.js", "captions.js", "fonts.js", "recordings.js", "live.js", "transitions.js", "studio.js", "timecode.js", "picture.js", "subtitles.js", "transcription.js", "sound.js", "catalog.js", "projects.js"):
        html = html.replace(f'<script src="{script}"></script>',
                            '<script>\n'+read(script)+'\n</script>')
    if local_installers:
        for name in ('qcut-windows-x64.exe', 'qcut-macos.pkg', 'SHA256SUMS.txt'):
            if not (root/'downloads'/name).is_file():
                raise FileNotFoundError(root/'downloads'/name)
        html = html.replace('https://github.com/yachtyao-wq/QCut/releases/latest/download/',
                            'downloads/')
    notices = "\n".join(read(name) for name in ("vendor/lucide-LICENSE",
                                                   "vendor/mp4-muxer-LICENSE", "vendor/webm-muxer-LICENSE", "vendor/mediabunny-LICENSE", "CREDITS.md"))
    html = html.replace("</body>", "<!--\n" + notices + "\n-->\n</body>")
    (root / "央视频轻剪.html").write_text(html, encoding="utf-8")
    # Keep previously bookmarked file URLs working on existing installations.
    if (root / "轻剪.html").is_file():
        (root / "轻剪.html").write_text(html, encoding="utf-8")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument('--local-installers', action='store_true', help='使用同级 downloads 目录中的安装包')
    build(parser.parse_args().local_installers)
