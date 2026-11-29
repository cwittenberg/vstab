#!/usr/bin/env python3
"""Add native zoom commands to the real menus of a verified browser workbench.

Both packagers verify their published archive or source-core inventory before
calling this deterministic hook. No server, worker or extension core is changed.
"""
import hashlib
from pathlib import Path
import re

START = '/*vstab-workbench-zoom-menu-v1:'
END = '/*vstab-workbench-zoom-menu-end*/'
COMMANDS = [('workbench.action.zoomIn', 'Zoom In'),
            ('workbench.action.zoomOut', 'Zoom Out'),
            ('workbench.action.zoomReset', 'Reset Zoom')]
BOOTSTRAP = re.compile(r'if\(!\w+\|\|!\w+\)throw new Error\("Missing web configuration element"\);')


def digest(source):
    return hashlib.sha256(source.encode()).hexdigest()


def patch(source):
    if START in source or END in source:
        pattern = re.compile(re.escape(START) + r'([a-f0-9]{64})\*/(.*?)' + re.escape(END), re.DOTALL)
        matches = list(pattern.finditer(source))
        if len(matches) != 1 or source.count(START) != 1 or source.count(END) != 1:
            raise ValueError('The workbench zoom menu hook is malformed.')
        found = matches[0]
        original = source[:found.start()] + source[found.end():]
        if digest(original) != found[1] or patch(original) != source:
            raise ValueError('The patched workbench zoom menu differs from its expected output.')
        return source
    aliases = set(re.findall(r'(\w+)\.appendMenuItem\((\w+)\.MenubarAppearanceMenu,', source))
    bootstraps = list(BOOTSTRAP.finditer(source))
    if len(aliases) != 1 or len(bootstraps) != 1:
        raise ValueError('Cannot identify the verified workbench menu registry and bootstrap.')
    registry, menus = next(iter(aliases))
    items = ''.join(f'{registry}.appendMenuItem({menus}.MenubarAppearanceMenu,'
                    f'{{command:{{id:"{command}",title:"{title}"}},group:"5_zoom",order:{order}}});'
                    for order, (command, title) in enumerate(COMMANDS, 1))
    hook = (START + digest(source) + '*/'
            'if(globalThis.__vstabControlOptions?.messagePorts?.has("vstab.android-controls")){' + items + '}' + END)
    point = bootstraps[0].end()
    return source[:point] + hook + source[point:]


def patch_file(path):
    original = path.read_text()
    result = patch(original)
    path.write_text(result)
    return {'source': 'workbench/local/patch-zoom-menu.py',
            'sourceSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            'originalSha256': digest(original), 'patchedSha256': digest(result)}
