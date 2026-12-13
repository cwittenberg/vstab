#!/usr/bin/env python3
"""Give Android quick inputs explicit Escape and outside-pointer cancellation.

The file picker intentionally ignores incidental focus loss, which also keeps
it open when a user clicks blank workbench space. Route explicit cancellation
through QuickInputController.hide so pending dialogs settle and focus returns.
"""
import base64
import hashlib
from pathlib import Path
import re

START = '/*vstab-quick-input-dismissal-v1:'
END = '/*vstab-quick-input-dismissal-end*/'
IDENTIFIER = r'[\w$]+'
BLUR = re.compile(
    rf'this\._register\((?P<tracker>{IDENTIFIER})\.onDidBlur\(\(\)=>\{{'
    r'!this\.getUI\(\)\.ignoreFocusOut&&!this\.options\.ignoreFocusOut\(\)&&this\.hide\(1\),')


def digest(source):
    return hashlib.sha256(source.encode()).hexdigest()


def patch(source):
    if START in source or END in source:
        pattern = re.compile(re.escape(START) + r'([A-Za-z0-9+/=]+)\*/(.*?)' + re.escape(END), re.DOTALL)
        found = list(pattern.finditer(source))
        if len(found) != 1 or source.count(START) != 1 or source.count(END) != 1:
            raise ValueError('The quick-input dismissal hook is malformed.')
        try:
            original = pattern.sub(lambda match: base64.b64decode(match[1], validate=True).decode(), source)
        except (ValueError, UnicodeDecodeError) as error:
            raise ValueError('The quick-input dismissal source marker is invalid.') from error
        if patch(original) != source:
            raise ValueError('The quick-input dismissal hook differs from its expected output.')
        return source

    matches = list(BLUR.finditer(source))
    if len(matches) != 1:
        raise ValueError('Cannot identify the verified QuickInputController blur handler.')
    anchor = matches[0]
    tracker = re.escape(anchor['tracker'])
    creation = re.compile(rf'let {tracker}={IDENTIFIER}\((?P<container>{IDENTIFIER})\);return this\._register\({tracker}\),')
    containers = list(creation.finditer(source, max(0, anchor.start() - 2048), anchor.start()))
    if len(containers) != 1:
        raise ValueError('Cannot identify the verified quick-input container.')
    container = containers[0]['container']
    # Subscribe to the controller's lifecycle. Document listeners exist only
    # while a quick input is visible, and disposal removes every listener.
    # Let nested confirmation dialogs/context menus consume cancellation first.
    hook = (
        'this._register((()=>{'
        'if(!globalThis.__vstabControlOptions?.messagePorts?.has("vstab.android-controls"))return{dispose(){}};'
        'let doc;'
        'const overlaySelector=".monaco-dialog-modal-block, .monaco-menu-container";'
        # Chat keeps a zero-size selection-menu container in the document.
        # A client rect alone therefore does not mean an overlay is open.
        'const visibleOverlay=node=>{if(!node?.matches?.(overlaySelector))return false;'
        'if(node.checkVisibility&&!node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return false;'
        'return Array.from(node.getClientRects()).some(rect=>rect.width>0&&rect.height>0)};'
        # Selection toolbars can remain rendered in another part of the app.
        # Only the menu receiving this event or owning deep keyboard focus
        # gets priority; an actual visible modal always shields its contents.
        'const blocked=event=>{let active=doc.activeElement;'
        'while(active?.shadowRoot?.activeElement)active=active.shadowRoot.activeElement;'
        'const path=event.composedPath?.()||[];'
        'const shields=node=>visibleOverlay(node)&&(node.matches(".monaco-dialog-modal-block")||'
        'path.includes(node)||node.contains?.(event.target)||node.contains?.(active));'
        'return path.some(shields)||'
        'Array.from(doc.querySelectorAll(overlaySelector)).some(shields)||'
        'Array.from(doc.querySelectorAll(".shadow-root-host, .context-view")).some(node=>'
        'Array.from(node.shadowRoot?.querySelectorAll(overlaySelector)||[]).some(shields))};'
        f'const inside=event=>event.composedPath?.().includes({container})||{container}.contains(event.target);'
        'const pointer=event=>{if(this.isVisible()&&event.button===0&&event.isPrimary!==false&&!inside(event)&&!blocked(event))this.hide(1)};'
        'const key=event=>{if(!this.isVisible()||event.defaultPrevented||event.isComposing||event.keyCode===229||'
        'event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||'
        '!(event.key==="Escape"||event.key==="Esc"||event.code==="Escape"||event.keyCode===27)||blocked(event))return;'
        'event.preventDefault();event.stopPropagation();this.hide(2)};'
        'const detach=()=>{if(doc){doc.removeEventListener("pointerdown",pointer,true);'
        'doc.removeEventListener("keydown",key,false);doc=undefined}};'
        f'const attach=()=>{{detach();doc={container}.ownerDocument;'
        'doc.addEventListener("pointerdown",pointer,true);doc.addEventListener("keydown",key,false)};'
        'this._register(this.onShow(attach));this._register(this.onHide(detach));'
        'return{dispose:detach}})()),'
    )
    encoded = base64.b64encode(anchor[0].encode()).decode()
    replacement = START + encoded + '*/' + hook + anchor[0] + END
    return source[:anchor.start()] + replacement + source[anchor.end():]


def patch_file(path):
    original = path.read_text()
    result = patch(original)
    path.write_text(result)
    return {'source': 'workbench/local/patch-quick-input-dismissal.py',
            'sourceSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            'originalSha256': digest(original), 'patchedSha256': digest(result)}
