"""Rewrite WordPress media URLs using an independently verified R2 URL map."""

from argparse import ArgumentParser
from collections import Counter
from pathlib import Path
from urllib.parse import unquote, urlsplit
import html
import json
import re


LEGACY_HOST = 'img.365d4u.com'
R2_HOST = 'img.3654u.top'
LEGACY_URL = re.compile(r'(?<![\w:/])(?:https?:)?//img\.365d4u\.com/[^\s"\'<>\\]+', re.IGNORECASE)


def source_identity(value):
    url = urlsplit(html.unescape(value))
    if url.netloc.lower() != LEGACY_HOST or url.scheme.lower() not in ('http', 'https', ''):
        raise ValueError('Map keys must use the legacy media host')
    return unquote(url.path, errors='strict'), url.query


def verified_map(path):
    data = json.loads(path.read_text(encoding='utf-8-sig'))
    if data['version'] != 1:
        raise ValueError('Unsupported media map version')
    mappings = {}
    for row in data['mappings']:
        source = source_identity(row['source_url'])
        target = urlsplit(row['r2_url'])
        segments = unquote(target.path, errors='strict').split('/')[1:]
        if (target.scheme != 'https' or target.netloc != R2_HOST or not segments
                or any(segment in ('', '.', '..') for segment in segments)
                or target.query or target.fragment or not re.fullmatch(r'[0-9a-f]{64}', row['sha256'])):
            raise ValueError('Media map contains an invalid R2 URL or missing digest')
        if source in mappings and mappings[source] != (row['r2_url'], row['sha256']):
            raise ValueError('Conflicting R2 mappings for the same legacy URL')
        mappings[source] = (row['r2_url'], row['sha256'])
    return mappings


def rewrite_media(value, mappings, counts):
    def replace(match):
        original = match.group()
        # Try the exact URL before treating punctuation as a srcset or CSS delimiter.
        for source in dict.fromkeys((original, original.rstrip(',)'))):
            try:
                destination = mappings.get(source_identity(source))
            except (ValueError, UnicodeError):
                continue
            if destination:
                counts['rewritten_urls'] += 1
                fragment = urlsplit(source).fragment
                return destination[0] + ('#' + fragment if fragment else '') + original[len(source):]
        counts['unmatched_urls'] += 1
        return original

    if isinstance(value, str):
        return LEGACY_URL.sub(replace, value)
    if isinstance(value, dict):
        return {key: rewrite_media(item, mappings, counts) for key, item in value.items()}
    if isinstance(value, list):
        return [rewrite_media(item, mappings, counts) for item in value]
    return value


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('map', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    if args.output.resolve() == args.source.resolve():
        parser.error('Choose a separate output to preserve the source export')
    counts = Counter()
    data = json.loads(args.source.read_text(encoding='utf-8-sig'))
    rewritten = rewrite_media(data, verified_map(args.map), counts)
    pending = args.output.with_suffix(args.output.suffix + '.tmp')
    pending.write_text(json.dumps(rewritten, ensure_ascii=False), encoding='utf-8')
    pending.replace(args.output)
    print(json.dumps(dict(counts)))


if __name__ == '__main__':
    main()
