"""从明确列出的运行文件生成小红书上传测试包。"""
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parent
build = root / 'build'
files = [
    'index.html', 'style.css', 'catalog.js', 'engine.js', 'cloud.js', 'platform.js', 'app.js',
    'assets/collectibles.png', 'assets/chest.png',
]
output = root / 'releases' / '0.2.0' / 'treasure-vault-0.2.0-xiaohongshu-test.zip'
output.parent.mkdir(parents=True, exist_ok=True)
with ZipFile(output, 'w', compression=ZIP_DEFLATED) as archive:
    for name in files:
        path = build / name
        if not path.is_file():
            raise FileNotFoundError(path)
        archive.write(path, name)
with ZipFile(output) as archive:
    if archive.testzip() is not None:
        raise RuntimeError('ZIP 校验失败')
    if archive.namelist().count('index.html') != 1:
        raise RuntimeError('缺少唯一的根目录入口')
print(output.name, output.stat().st_size, 'bytes')
