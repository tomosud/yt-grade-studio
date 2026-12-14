"""YTGradeStudio.exe (Python の無い Windows PC 向けのデスクトップ版) を作る。

    python -m pip install pyinstaller pillow      # 初回だけ (配るものは、起動部を作り直した PyInstaller で。README の「exe を作る」)
    python tools/build_exe.py                     # dist/YTGradeStudio.exe と dist/latest.json
    python tools/build_exe.py --out D:/tmp/dist   # 別の場所に作る

中身: bridge/desktop.py (起動部) + bridge/ue_bridge.py (run.bat と同じサーバーと橋渡し) + HEAD のページ 1 版ぶん (参考写真 refs/ を除く)。
版番号は bridge/ue_bridge.py の VERSION だけ。exe の版情報と /v1/status にはビルドしたコミットも入る。
コミットしていない変更があると +dirty が付く。+dirty の exe は配らない。build/ と dist/ は git に入れない。
"""
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NAME = 'YTGradeStudio'


def git(*args, text=True):
    r = subprocess.run(['git', '-c', 'core.quotepath=off', *args], cwd=ROOT, capture_output=True, check=True)
    return r.stdout.decode('utf-8').strip() if text else r.stdout


def read_version():
    return re.search(r"^VERSION = '([0-9.]+)'", (ROOT / 'bridge' / 'ue_bridge.py').read_text('utf-8'), re.M).group(1)


def commit_text():
    dirty = '+dirty' if (git('status', '--porcelain', '--untracked-files=no') or git('status', '--porcelain', '--untracked-files=all', '--', 'bridge')) else ''
    return f"{git('rev-parse', '--short=7', 'HEAD')}{dirty}, {git('log', '-1', '--format=%cs')}"


def bootloader(require_own):
    """PyInstaller の起動部が、この PC でビルドし直したものか。公式の wheel の起動部は、署名の無い exe が Defender の判定に掛かりやすい。
    見分け: 公式の wheel は py3-none-win_amd64 の札、ソースから作って入れたものは py3-none-any。"""
    from importlib.metadata import distribution
    import PyInstaller
    tags = [x.split(':', 1)[1].strip() for x in (distribution('pyinstaller').read_text('WHEEL') or '').splitlines() if x.startswith('Tag:')]
    own = bool(tags) and all(t.endswith('-any') for t in tags)
    print(f"bootloader: {'built on this PC' if own else 'from the official wheel'} (PyInstaller {PyInstaller.__version__}, {', '.join(tags)})")
    if require_own and not own:
        raise SystemExit('The PyInstaller bootloader is the one from the official wheel. Rebuild it (README, "exe を作る").')


def make_icon(path):
    from PIL import Image, ImageDraw
    n = 256
    im = Image.new('RGBA', (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((8, 8, n - 8, n - 8), 48, fill=(27, 29, 34, 255))
    d.ellipse((48, 48, n - 48, n - 48), outline=(240, 136, 62, 255), width=22)
    d.ellipse((104, 104, n - 104, n - 104), fill=(240, 136, 62, 255))
    im.save(path, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (256, 256)])


def write_generated(gen, version, commit):
    if gen.exists():
        shutil.rmtree(gen)
    (gen / 'pages' / 'blobs').mkdir(parents=True)
    (gen / 'ytgs_build_info.py').write_text(f'COMMIT = {commit!r}\n', 'utf-8')
    make_icon(gen / 'icon.ico')
    n = tuple((list(int(x) for x in version.split('.')) + [0, 0, 0, 0])[:4])
    strings = {'CompanyName': 'tomosud', 'FileDescription': 'YT Grade Studio', 'FileVersion': version, 'InternalName': NAME,
               'LegalCopyright': 'tomosud', 'OriginalFilename': NAME + '.exe', 'ProductName': 'YT Grade Studio', 'ProductVersion': f'{version} ({commit})'}
    items = ',\n'.join(f'      StringStruct({k!r}, {v!r})' for k, v in strings.items())
    (gen / 'version_info.txt').write_text(f"""VSVersionInfo(
  ffi=FixedFileInfo(filevers={n}, prodvers={n}, mask=0x3f, flags=0x0, OS=0x40004, fileType=0x1, subtype=0x0, date=(0, 0)),
  kids=[
    StringFileInfo([StringTable('040904b0', [
{items}
    ])]),
    VarFileInfo([VarStruct('Translation', [0x0409, 1200])])
  ]
)
""", 'utf-8')
    # 同梱するページ: HEAD の pages.json と、その中身 (git の blob そのもの = 公開ページが配る中身)
    man = json.loads(git('show', 'HEAD:pages.json'))
    head = dict(x.split('\t')[::-1] for x in (y.split(' ', 2)[2] for y in git('ls-tree', '-r', 'HEAD').splitlines()))
    size = 0
    for rel, h in man['files'].items():
        if head.get(rel) != h:
            raise SystemExit(f'pages.json in HEAD does not match the committed {rel}. Run tools/bump_version.py and commit.')
        if not any(rel.startswith(x) for x in man.get('lazy', [])):
            data = git('cat-file', 'blob', h, text=False)
            (gen / 'pages' / 'blobs' / h).write_bytes(data)
            size += len(data)
    (gen / 'pages' / 'manifest.json').write_text(json.dumps(man), 'utf-8')
    print(f"bundled page: version {man['version']}, {len(list((gen / 'pages' / 'blobs').iterdir()))} files, {size / 1e6:.1f} MB")
    return man['version']


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--out', type=Path, default=ROOT / 'dist', help='where to put the exe (default dist/)')
    ap.add_argument('--require-own-bootloader', action='store_true', help='stop if the PyInstaller bootloader is the official one (for a build to hand out)')
    a = ap.parse_args()
    try:
        import PyInstaller  # noqa: F401
        import PIL  # noqa: F401
    except ImportError:
        raise SystemExit('PyInstaller and Pillow are needed: python -m pip install pyinstaller pillow')
    bootloader(a.require_own_bootloader)
    version, commit = read_version(), commit_text()
    print(f'building {NAME} {version} ({commit})')
    build = ROOT / 'build'
    gen = build / 'gen'
    write_generated(gen, version, commit)
    out = a.out.resolve()
    exe = out / (NAME + '.exe')
    for old in (exe, out / 'latest.json'):
        if old.exists():
            old.unlink()
    subprocess.run([sys.executable, '-m', 'PyInstaller', str(ROOT / 'bridge' / 'desktop.py'), '--name', NAME, '--onefile', '--windowed', '--noconfirm', '--clean',
                    '--distpath', str(out), '--workpath', str(build / 'pyinstaller'), '--specpath', str(build),
                    '--paths', str(ROOT / 'bridge'), '--paths', str(gen), '--hidden-import', 'ytgs_build_info',
                    '--icon', str(gen / 'icon.ico'), '--version-file', str(gen / 'version_info.txt'),
                    '--add-data', f"{gen / 'pages'};pages"], check=True, cwd=ROOT)
    # 確かめる: 作った exe が版とコミットを答えるか
    probe = build / 'version_probe.json'
    subprocess.run([str(exe), '--version-json', str(probe)], check=True, timeout=120)
    got = json.loads(probe.read_text('utf-8'))
    if got != {'version': version, 'commit': commit}:
        raise SystemExit(f'the exe reports {got}, expected {version} ({commit})')
    data = exe.read_bytes()
    (out / 'latest.json').write_text(json.dumps({'version': version, 'file': exe.name, 'size': len(data), 'sha256': hashlib.sha256(data).hexdigest(), 'commit': commit}, indent=1) + '\n', 'utf-8')
    print(f'ok: {exe} ({len(data) / 1e6:.1f} MB), reports {version} ({commit})')
    if '+dirty' in commit:
        print('NOTE: built with uncommitted changes (+dirty). Do not hand this exe out.')


if __name__ == '__main__':
    main()
