#!/usr/bin/env python3
"""Keep Android menus open while the keyboard changes viewport height.

The verified browser workbenches dismiss the menubar on every resize and
context menus on every layout. Focusing either menu hides Android's keyboard,
so those listeners dismiss the menu the user just opened. Preserve and relayout
menus for height-only or redundant Android updates, while retaining dismissal
on rotation/width changes and the ordinary outside-click and Escape handlers.
"""
import base64
import hashlib
from pathlib import Path
import re

START = '/*vstab-menu-stability-v1:'
END = '/*vstab-menu-stability-end*/'
IDENTIFIER = r'[\w$]+'
MENUBAR = re.compile(
    rf'(?P<listen>{IDENTIFIER})\((?P<window>{IDENTIFIER}),(?P<events>{IDENTIFIER})\.RESIZE,'
    rf'\(\)=>\{{this\.menubar&&!\((?P<ios>{IDENTIFIER})&&(?P<features>{IDENTIFIER})\.pointerEvents\)'
    r'&&this\.menubar\.blur\(\)\}\)')
CONTEXT_SHOW = re.compile(
    rf'this\.delegate=(?P<delegate>{IDENTIFIER}),(?P<position>{IDENTIFIER})\(this\.domPosition\)'
    r'&&this\.trackPopoverOwner\(\),this\.doLayout\(\),this\.delegate===(?P=delegate)&&(?P=delegate)\.focus\?\.\(\)')
CONTEXT_LAYOUT = re.compile(
    rf'this\.delegate\.canRelayout===!1&&!\((?P<ios>{IDENTIFIER})&&(?P<features>{IDENTIFIER})\.pointerEvents\)')


def digest(source):
    return hashlib.sha256(source.encode()).hexdigest()


def marked(name, original, replacement):
    encoded = base64.b64encode(original.encode()).decode()
    return START + name + ':' + encoded + '*/' + replacement + END


def patch(source):
    if START in source or END in source:
        pattern = re.compile(re.escape(START) + r'([a-z-]+):([A-Za-z0-9+/=]+)\*/(.*?)' + re.escape(END), re.DOTALL)
        found = list(pattern.finditer(source))
        if (len(found) != 3 or source.count(START) != 3 or source.count(END) != 3
                or {item[1] for item in found} != {'menubar', 'context-show', 'context-layout'}):
            raise ValueError('The Android menu stability hooks are malformed.')
        try:
            original = pattern.sub(lambda match: base64.b64decode(match[2], validate=True).decode(), source)
        except (ValueError, UnicodeDecodeError) as error:
            raise ValueError('The Android menu stability source markers are invalid.') from error
        if patch(original) != source:
            raise ValueError('The patched Android menus differ from their expected output.')
        return source

    matches = [list(pattern.finditer(source)) for pattern in (MENUBAR, CONTEXT_SHOW, CONTEXT_LAYOUT)]
    if any(len(found) != 1 for found in matches):
        raise ValueError('Cannot identify the verified menubar and context-menu resize handlers.')

    menubar, show, layout = (found[0] for found in matches)
    window, features = menubar['window'], menubar['features']
    listener = (f'(()=>{{let width={window}.innerWidth;return {menubar["listen"]}('
                f'{window},{menubar["events"]}.RESIZE,()=>{{const sameWidth={window}.innerWidth===width;'
                f'width={window}.innerWidth;this.menubar&&!({menubar["ios"]}&&{features}.pointerEvents)'
                f'&&!(/Android/i.test({window}.navigator.userAgent)&&{features}.pointerEvents&&sameWidth)'
                '&&this.menubar.blur()})})()')
    context_window = 'this.view.ownerDocument.defaultView'
    capture = show[0].replace('this.delegate=' + show['delegate'] + ',',
        'this.delegate=' + show['delegate'] + ',this.__vstabContextMenuWidth=' + context_window + '.innerWidth,', 1)
    condition = (layout[0] + f'&&!(/Android/i.test({context_window}.navigator.userAgent)'
                 f'&&{layout["features"]}.pointerEvents&&{context_window}.innerWidth===this.__vstabContextMenuWidth)')
    replacements = [(menubar, 'menubar', listener), (show, 'context-show', capture), (layout, 'context-layout', condition)]
    for found, name, replacement in sorted(replacements, key=lambda item: item[0].start(), reverse=True):
        source = source[:found.start()] + marked(name, found[0], replacement) + source[found.end():]
    return source


def patch_file(path):
    original = path.read_text()
    result = patch(original)
    path.write_text(result)
    return {'source': 'workbench/local/patch-menu-stability.py',
            'sourceSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            'originalSha256': digest(original), 'patchedSha256': digest(result)}
