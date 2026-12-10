"""Package the standalone storefront without artifacts from older checkouts."""
import re


def add_storefront(tar, root):
    storefront = root / 'apps/storefront'
    for directory in ('src', 'templates', 'public/assets'):
        for file in sorted((storefront / directory).rglob('*')):
            if not file.is_file():
                continue
            relative = file.relative_to(storefront)
            if 'invoice-source' in relative.parts:
                continue
            if relative.parts[:3] == ('public', 'assets', 'fonts') and file.match('rP*.woff2'):
                continue
            if relative.parent.as_posix() == 'templates' and (
                file.name in {'shell.html', 'invoice-payment.html', 'routes.json'}
                or re.fullmatch(r'[0-9a-f]{16}\.html', file.name)
            ):
                continue
            tar.add(file, arcname=file.relative_to(root).as_posix())
    for name in ('package.json', 'package-lock.json'):
        file = storefront / name
        tar.add(file, arcname=file.relative_to(root).as_posix())
