#!/usr/bin/env python3
"""Exercise picker cancellation, focus return, nested UI, and listener lifetime."""
import json
from pathlib import Path
import runpy
import subprocess
import unittest

HOOK = runpy.run_path(str(Path(__file__).with_name('patch-quick-input-dismissal.py')))
FIXTURE = '''
class Controller {
  wire(t){let ee=track(t);return this._register(ee),this._register(ee.onDidBlur(()=>{!this.getUI().ignoreFocusOut&&!this.options.ignoreFocusOut()&&this.hide(1),this.inQuickInputContext.set(false),this.endOfQuickInputBoxContext.set(false),this.previousFocusElement=undefined})),0}
}
'''
HARNESS = r'''
const assert=require('node:assert/strict');
function emitter(){const listeners=new Set();const event=fn=>{listeners.add(fn);return{dispose:()=>listeners.delete(fn)}};event.fire=()=>{for(const fn of [...listeners])fn()};return event}
function track(){return{onDidBlur:()=>({dispose(){}}),dispose(){}}}
class Doc {
  constructor(){this.listeners=[];this.overlays=[];this.contexts=[];this.activeElement={inside:true}}
  addEventListener(type,fn,capture){this.listeners.push({type,fn,capture})}
  removeEventListener(type,fn,capture){this.listeners=this.listeners.filter(row=>row.type!==type||row.fn!==fn||row.capture!==capture)}
  querySelectorAll(selector){return selector==='.shadow-root-host, .context-view'?this.contexts:this.overlays}
  send(type,properties={}){const event={type,key:'',code:'',keyCode:0,button:0,isPrimary:true,target:{},defaultPrevented:false,stopped:false,composedPath(){return[this.target]},preventDefault(){this.defaultPrevented=true},stopPropagation(){this.stopped=true},...properties};for(const row of [...this.listeners])if(row.type===type)row.fn(event);return event}
}
globalThis.__vstabControlOptions={messagePorts:new Map([['vstab.android-controls',{}]])};
SOURCE
const doc=new Doc(),container={ownerDocument:doc,contains:target=>!!target?.inside};
const c=new Controller();Object.assign(c,{visible:false,calls:[],settled:0,focusReturned:0,registered:[],onShow:emitter(),onHide:emitter(),options:{ignoreFocusOut:()=>true},inQuickInputContext:{set(){}},endOfQuickInputBoxContext:{set(){}}});
c._register=function(value){this.registered.push(value);return value};
c.getUI=()=>({ignoreFocusOut:true,container});
c.isVisible=()=>c.visible;
c.hide=reason=>{if(!c.visible)return;c.calls.push(reason);c.visible=false;c.settled++;c.focusReturned++;c.onHide.fire()};
c.show=()=>{c.visible=true;c.onShow.fire()};
c.dispose=()=>{for(const entry of c.registered)entry.dispose()};
ACTION
console.log(JSON.stringify({passed:true}));
'''


def simulate(action, *, native=True):
    script = HARNESS.replace('SOURCE', HOOK['patch'](FIXTURE)).replace('ACTION',
        ('' if native else 'globalThis.__vstabControlOptions={};') + 'c.wire(container);' + action)
    return json.loads(subprocess.check_output(['node', '-e', script], text=True))


class QuickInputDismissal(unittest.TestCase):
    def test_outside_click_settles_dialog_and_returns_focus_without_blocking_clicked_control(self):
        simulate('''
        assert.equal(doc.listeners.length,0);c.show();
        const event=doc.send('pointerdown');
        assert.deepEqual(c.calls,[1]);assert.equal(c.settled,1);assert.equal(c.focusReturned,1);
        assert.equal(c.visible,false);assert.equal(event.defaultPrevented,false);assert.equal(event.stopped,false);
        doc.send('pointerdown');assert.equal(c.settled,1);assert.equal(doc.listeners.length,0);
        ''')

    def test_inside_input_list_and_accept_button_and_normal_keys_are_preserved(self):
        simulate('''
        c.show();
        for(const name of ['input','list','OK'])doc.send('pointerdown',{target:{inside:true,name}});
        doc.send('pointerdown',{target:{},composedPath:()=>[{},container]});
        for(const key of ['Enter','a','ArrowDown','Tab'])doc.send('keydown',{key});
        assert.equal(c.visible,true);assert.deepEqual(c.calls,[]);
        ''')

    def test_escape_key_code_and_legacy_identity_each_cancel_the_actual_controller(self):
        simulate('''
        for(const properties of [{key:'Escape'},{key:'Esc'},{key:'Unidentified',code:'Escape'},{key:'Unidentified',keyCode:27}]){
          c.show();const event=doc.send('keydown',properties);assert.equal(event.defaultPrevented,true);assert.equal(event.stopped,true);assert.equal(c.visible,false);
        }
        assert.deepEqual(c.calls,[2,2,2,2]);assert.equal(c.settled,4);assert.equal(c.focusReturned,4);
        ''')

    def test_composition_modified_and_already_handled_escape_are_preserved(self):
        simulate('''
        c.show();
        for(const properties of [{isComposing:true},{keyCode:229},{ctrlKey:true},{altKey:true},{shiftKey:true},{metaKey:true},{defaultPrevented:true}]){
          doc.send('keydown',{key:'Escape',...properties});assert.equal(c.visible,true);
        }
        assert.deepEqual(c.calls,[]);
        ''')

    def test_nested_confirmation_and_context_menus_receive_dismissal_first(self):
        simulate('''
        const overlay=visible=>({matches:()=>true,getClientRects:()=>visible?[{width:120,height:80}]:[]});
        c.show();doc.overlays=[overlay(true)];doc.send('keydown',{key:'Escape'});doc.send('pointerdown');assert.equal(c.visible,true);
        // Real ContextView uses .shadow-root-host with .context-view and its
        // menu in the shadow tree, rather than attaching a root to the view.
        doc.overlays=[];doc.contexts=[{className:'shadow-root-host',shadowRoot:{querySelectorAll:()=>[overlay(true)]}}];
        doc.send('keydown',{key:'Escape'});doc.send('pointerdown');assert.equal(c.visible,true);
        doc.contexts=[];const nested=overlay(true);doc.send('keydown',{key:'Escape',composedPath:()=>[nested]});assert.equal(c.visible,true);
        doc.overlays=[overlay(false)];doc.send('keydown',{key:'Escape'});assert.equal(c.visible,false);assert.deepEqual(c.calls,[2]);
        ''')

    def test_zero_size_chat_selection_menu_does_not_block_escape_or_outside_click(self):
        simulate('''
        for(const rect of [{width:0,height:0},{width:0,height:80},{width:120,height:0}]){
          doc.overlays=[{className:'context-view chat-response-selection-menu monaco-menu-container',matches:()=>true,getClientRects:()=>[rect]}];
          c.show();doc.send('keydown',{key:'Escape'});assert.equal(c.visible,false);
          c.show();doc.send('pointerdown');assert.equal(c.visible,false);
        }
        assert.deepEqual(c.calls,[2,1,2,1,2,1]);
        ''')

    def test_css_hidden_or_transparent_menu_does_not_block_cancellation(self):
        simulate('''
        let visibilityOptions;
        doc.overlays=[{matches:()=>true,getClientRects:()=>[{width:120,height:80}],checkVisibility:options=>{visibilityOptions=options;return false}}];
        c.show();doc.send('keydown',{key:'Escape'});assert.equal(c.visible,false);
        assert.equal(visibilityOptions.checkOpacity,true);assert.equal(visibilityOptions.checkVisibilityCSS,true);
        c.show();doc.send('pointerdown');assert.equal(c.visible,false);assert.deepEqual(c.calls,[2,1]);
        // A real visible nested menu retains priority over its picker.
        doc.overlays=[{matches:()=>true,getClientRects:()=>[{width:120,height:80}],checkVisibility:()=>true}];
        c.show();doc.send('keydown',{key:'Escape'});doc.send('pointerdown');assert.equal(c.visible,true);
        ''')

    def test_background_chat_selection_menu_does_not_block_focused_picker(self):
        simulate('''
        const menu={className:'context-view chat-response-selection-menu monaco-menu-container',
          matches:selector=>selector.includes('.monaco-menu-container'),
          getClientRects:()=>[{width:120,height:80}],checkVisibility:()=>true,
          contains:element=>!!element?.inMenu};
        // Chat can retain a rendered selection toolbar behind the picker.
        // The picker input owns focus and must still accept cancellation.
        doc.overlays=[menu];doc.activeElement={inside:true};
        c.show();doc.send('keydown',{key:'Escape'});assert.equal(c.visible,false);
        c.show();doc.send('pointerdown');assert.equal(c.visible,false);
        // A genuinely focused nested menu receives Escape/outside clicks first.
        c.show();doc.activeElement={inMenu:true};
        doc.send('keydown',{key:'Escape'});doc.send('pointerdown');assert.equal(c.visible,true);
        // Focus can be nested in an actual context-view shadow tree.
        doc.overlays=[];doc.contexts=[{shadowRoot:{querySelectorAll:()=>[menu]}}];
        doc.activeElement={shadowRoot:{activeElement:{inMenu:true}}};
        doc.send('keydown',{key:'Escape'});doc.send('pointerdown');assert.equal(c.visible,true);
        // Clicking a menu before browser focus changes must preserve it too.
        doc.activeElement={inside:true};
        doc.send('pointerdown',{composedPath:()=>[{inMenu:true},menu]});assert.equal(c.visible,true);
        doc.contexts=[];doc.send('keydown',{key:'Escape'});assert.equal(c.visible,false);
        ''')

    def test_right_click_and_secondary_touch_do_not_dismiss(self):
        simulate('''
        c.show();doc.send('pointerdown',{button:2});doc.send('pointerdown',{isPrimary:false});assert.equal(c.visible,true);
        doc.send('pointerdown',{button:0,pointerType:'touch'});assert.equal(c.visible,false);
        ''')

    def test_listener_lifetime_follows_show_hide_document_and_controller_disposal(self):
        simulate('''
        assert.equal(doc.listeners.length,0);c.show();assert.equal(doc.listeners.length,2);
        c.show();assert.equal(doc.listeners.length,2);
        const second=new Doc();container.ownerDocument=second;c.show();assert.equal(doc.listeners.length,0);assert.equal(second.listeners.length,2);
        c.hide(2);assert.equal(second.listeners.length,0);c.show();assert.equal(second.listeners.length,2);
        c.dispose();assert.equal(second.listeners.length,0);c.show();assert.equal(second.listeners.length,0);
        ''')

    def test_other_embedders_keep_existing_behavior(self):
        simulate('c.show();assert.equal(doc.listeners.length,0);doc.send("pointerdown");doc.send("keydown",{key:"Escape"});assert.equal(c.visible,true);', native=False)

    def test_repeat_patch_and_integrity_validation(self):
        patched = HOOK['patch'](FIXTURE)
        self.assertEqual(HOOK['patch'](patched), patched)
        for changed in (patched.replace('this.hide(2)', 'this.hide(1)'),
                        patched.replace(HOOK['END'], ''), patched + HOOK['END']):
            with self.assertRaises(ValueError):
                HOOK['patch'](changed)

    def test_changed_ambiguous_or_unpaired_controller_is_rejected(self):
        for source in ('unrelated', FIXTURE + FIXTURE, FIXTURE.replace('this.hide(1)', 'this.hide(3)'),
                       FIXTURE.replace('let ee=track(t)', 'const ee=track(t)')):
            with self.assertRaises(ValueError):
                HOOK['patch'](source)


if __name__ == '__main__':
    unittest.main()
