#!/usr/bin/env python3
"""Deliver Android keyCode-229 terminal commits from input, after DOM mutation.

The pinned xterm helper polls its textarea with setTimeout(0). Android WebView
can run that timer before commitText updates the textarea, dropping the key.
Keep desktop polling and IME composition unchanged; consume a pending Android
commit at the start of xterm's real input handler, including after keyup.
"""
import base64
import hashlib
from pathlib import Path
import re

UPSTREAM_SHA256 = 'b9d55c3896ab69b6358c13feed9da79f9054620f25491ad42a99bb01a4d47d1f'
TARGET = 'node_modules/@xterm/xterm/lib/xterm.mjs'
UPSTREAM_SHA256_BY_TARGET = {
    TARGET: UPSTREAM_SHA256,
    'node_modules/@xterm/xterm/lib/xterm.js': 'e406761f5195adbd8d3975be407ef80708ec9ab1f4118ba5787a725bb7b37dc9',
}
TARGETS = tuple(UPSTREAM_SHA256_BY_TARGET)
START = '/*vstab-xterm-android-input-v1:'
END = '/*vstab-xterm-android-input-end*/'

# Exact original handler in the pinned @xterm/xterm 6.1.0-beta.304 module.
ORIGINAL_HELPER = ('_handleAnyTextareaChanges(){if(this._textareaChangeTimer)return;let i=this._textarea.value;'
    'this._textareaChangeTimer=window.setTimeout(()=>{if(this._textareaChangeTimer=void 0,!this._isComposing)'
    '{let e=this._textarea.value,t=e.replace(i,"");this._dataAlreadySent=t,e.length>i.length?'
    'this._coreService.triggerDataEvent(t,!0):e.length<i.length?this._coreService.triggerDataEvent("\\x7F",!0):'
    'e.length===i.length&&e!==i&&this._coreService.triggerDataEvent(e,!0)}},0)}')
ORIGINAL_UMD_HELPER = ('_handleAnyTextareaChanges(){if(this._textareaChangeTimer)return;const e=this._textarea.value;'
    'this._textareaChangeTimer=window.setTimeout(()=>{if(this._textareaChangeTimer=void 0,!this._isComposing)'
    '{const t=this._textarea.value,i=t.replace(e,"");this._dataAlreadySent=i,t.length>e.length?'
    'this._coreService.triggerDataEvent(i,!0):t.length<e.length?this._coreService.triggerDataEvent("\x7f",!0):'
    't.length===e.length&&t!==e&&this._coreService.triggerDataEvent(t,!0)}},0)}')

ANDROID_METHODS = '''dispose(){this.__vstabAndroidInput=void 0}
handleInput(event){
const before=this.__vstabAndroidInput;this.__vstabAndroidInput=void 0;
if(before===void 0||this._isComposing||event.isComposing||
!["insertText","insertReplacementText","deleteContentBackward","deleteContentForward"].includes(event.inputType))return false;
const after=this._textarea.value,diff=after.replace(before,"");this._dataAlreadySent=diff;
if(after.length>before.length)this._coreService.triggerDataEvent(diff,true);
else if(after.length<before.length)this._coreService.triggerDataEvent("\\x7f",true);
else if(after!==before)this._coreService.triggerDataEvent(after,true);
return true;
}
'''
ANDROID_PREFIX = ('_handleAnyTextareaChanges(){'
    'if(/Android/i.test(this._textarea.ownerDocument.defaultView?.navigator.userAgent||""))'
    '{this.__vstabAndroidInput=this._textarea.value;return;}')


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def unmark(source):
    pattern = re.compile(re.escape(START) + r'([a-z-]+):([A-Za-z0-9+/=]+)\*/(.*?)' + re.escape(END), re.DOTALL)
    found = list(pattern.finditer(source))
    if (len(found) != 5 or source.count(START) != 5 or source.count(END) != 5
            or {item[1] for item in found} != {'helper', 'keydown', 'composition', 'input', 'lifecycle'}):
        raise ValueError('The Android terminal input hooks are malformed.')
    try:
        return pattern.sub(lambda match: base64.b64decode(match[2], validate=True).decode(), source)
    except (ValueError, UnicodeDecodeError) as error:
        raise ValueError('The Android terminal input source markers are invalid.') from error


def patch(source):
    if START in source or END in source:
        original = unmark(source)
        if patch(original) != source:
            raise ValueError('The patched Android terminal differs from its expected output.')
        return source
    input_handler = re.compile(r'_inputEvent\((?P<event>[\w$]+)\)\{')
    keydown = re.compile(r'keydown\((?P<event>[\w$]+)\)\{')
    lifecycle = re.compile(r'this\._compositionHelper=this\._instantiationService\.createInstance\([\w$.]+,this\.textarea,this\._compositionView\)')
    helpers = [value for value in (ORIGINAL_HELPER, ORIGINAL_UMD_HELPER) if source.count(value) == 1]
    if len(helpers) != 1:
        raise ValueError('Cannot identify the verified ESM or UMD xterm textarea handler.')
    original_helper = helpers[0]
    specifications = [
        (re.compile(re.escape(original_helper)), 'helper',
            lambda match: ANDROID_METHODS + original_helper.replace('_handleAnyTextareaChanges(){', ANDROID_PREFIX, 1)),
        (keydown, 'keydown', lambda match: match[0] + 'this.__vstabAndroidInput=void 0;'),
        (re.compile(r'compositionstart\(\)\{'), 'composition', lambda match: match[0] + 'this.__vstabAndroidInput=void 0;'),
        (input_handler, 'input', lambda match: match[0] + f'if(this._compositionHelper.handleInput({match["event"]}))return true;'),
        (lifecycle, 'lifecycle', lambda match: match[0].replace('=this._instantiationService', '=this._register(this._instantiationService', 1) + ')'),
    ]
    replacements = []
    for pattern, name, replacement in specifications:
        found = list(pattern.finditer(source))
        if len(found) != 1:
            raise ValueError('Cannot identify the verified xterm Android input handler: ' + name)
        match = found[0]
        original = base64.b64encode(match[0].encode()).decode()
        replacements.append((match, START + name + ':' + original + '*/' + replacement(match) + END))
    for match, replacement in sorted(replacements, key=lambda item: item[0].start(), reverse=True):
        source = source[:match.start()] + replacement + source[match.end():]
    return source


def patch_file(path):
    targets = [target for target in TARGETS if Path(target).name == path.name]
    if len(targets) != 1:
        raise ValueError('Choose the pinned xterm.js or xterm.mjs browser module.')
    target = targets[0]
    original = path.read_text()
    upstream = unmark(original) if START in original or END in original else original
    if digest(upstream) != UPSTREAM_SHA256_BY_TARGET[target]:
        raise ValueError('The xterm module differs from the pinned upstream input.')
    result = patch(original)
    source_patch = Path(__file__).with_name('xterm-android-input.patch')
    if not source_patch.is_file():
        raise ValueError('The xterm Android input source patch is missing.')
    path.write_text(result)
    return {'source': 'workbench/local/patch-xterm-android-input.py',
            'sourceSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            'sourcePatch': 'workbench/local/xterm-android-input.patch',
            'sourcePatchSha256': hashlib.sha256(source_patch.read_bytes()).hexdigest(),
            'target': target, 'upstreamSha256': UPSTREAM_SHA256_BY_TARGET[target],
            'originalSha256': digest(original), 'patchedSha256': digest(result)}


if __name__ == '__main__':
    import argparse
    import json
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('module', type=Path)
    arguments = parser.parse_args()
    print(json.dumps(patch_file(arguments.module), indent=2))
