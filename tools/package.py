"""Assemble deterministic public archives from a reviewed list of files."""
from hashlib import sha256
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo
import json

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'docs/downloads'
VERSION = json.loads((ROOT / 'package.json').read_text())['version']
FILES = (ROOT / 'tools/public-files.txt').read_text().splitlines()

def archive(path, prefix, names):
    with ZipFile(path, 'w') as out:
        for name in sorted(names):
            file = ROOT / name
            if file.resolve() != file or not file.is_relative_to(ROOT) or '..' in file.parts:
                raise ValueError(name)
            info = ZipInfo(prefix + '/' + name)
            info.external_attr = 0o100644 << 16
            store = file.suffix in {'.zip', '.mp4', '.webp', '.png', '.gz', '.woff2'}
            out.writestr(info, file.read_bytes(), compress_type=ZIP_STORED if store else ZIP_DEFLATED)
    with ZipFile(path) as check:
        if check.testzip() is not None:
            raise ValueError(path)
    print(path.name, len(names), 'files')

if __name__ == '__main__':
    brand = [n for n in FILES if n.startswith('docs/brand/') and n != 'docs/brand/index.html']
    brand += ['LICENSE', 'NOTICE', 'THIRD_PARTY.md', 'docs/images/social.png', 'docs/images/dashboard.webp', 'docs/images/phone.webp']
    archive(OUT / 'serrin-brand.zip', 'Serrin-brand', brand)
    archive(OUT / 'serrin-source.zip', 'serrin-' + VERSION, FILES + ['docs/downloads/serrin-brand.zip'])
    downloads = ['serrin-card.js', 'serrin-brand.zip', 'serrin-source.zip', 'third-party.txt']
    (OUT / 'SHA256SUMS.txt').write_text(''.join(sha256((OUT / n).read_bytes()).hexdigest() + '  ' + n + '\n' for n in downloads))
