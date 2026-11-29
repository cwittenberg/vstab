#!/usr/bin/env python3
"""Run browser menu resize handlers through keyboard and rotation sequences."""
import json
from pathlib import Path
import runpy
import subprocess
import unittest

HOOK = runpy.run_path(str(Path(__file__).with_name('patch-menu-stability.py')))
FIXTURE = '''
class Menubar {
  registerListeners(){this.listener=G(win,events.RESIZE,()=>{this.menubar&&!(ios&&features.pointerEvents)&&this.menubar.blur()})}
}
class ContextView {
  show(e){this.delegate=e,isPopover(this.domPosition)&&this.trackPopoverOwner(),this.doLayout(),this.delegate===e&&e.focus?.()}
  layout(){if(this.isVisible()){if(this.delegate.canRelayout===!1&&!(ios&&features.pointerEvents)){this.hide();return}this.delegate?.layout?.(),this.doLayout()}}
}
'''


def simulate(*, android=True, ios=False, pointers=True, patched=True):
    script = '''
const win={innerWidth:1200,innerHeight:800,navigator:{userAgent:ANDROID?'Android':'Linux'}};
const ios=IOS,features={pointerEvents:POINTERS},events={RESIZE:'resize'};
const G=(_window,_event,listener)=>listener,isPopover=()=>false;
SOURCE
const menubar=new Menubar();let menuOpen=true;menubar.menubar={blur(){menuOpen=false}};menubar.registerListeners();
const context=new ContextView();context.view={ownerDocument:{defaultView:win}};
context.visible=true;context.isVisible=()=>context.visible;context.hide=()=>{context.visible=false};
context.doLayout=()=>{context.position=win.innerHeight};context.show({canRelayout:false});
const results=[];
for (const [width,height] of [[1200,800],[1200,400],[1200,800],[800,1200]]){
  win.innerWidth=width;win.innerHeight=height;menubar.listener();context.layout();
  results.push({menubar:menuOpen,context:context.visible,position:context.position});
}
// A fresh context view after rotation captures its new width.
context.visible=true;context.show({canRelayout:false});win.innerHeight=600;context.layout();
console.log(JSON.stringify({results,reopened:context.visible,position:context.position}));
'''.replace('ANDROID', json.dumps(android)).replace('IOS', json.dumps(ios)).replace('POINTERS', json.dumps(pointers))
    script = script.replace('SOURCE', HOOK['patch'](FIXTURE) if patched else FIXTURE)
    return json.loads(subprocess.check_output(['node', '-e', script], text=True))


class MenuStability(unittest.TestCase):
    def test_android_keyboard_and_redundant_layout_preserve_menus_but_rotation_dismisses(self):
        result = simulate()
        self.assertEqual([(row['menubar'], row['context']) for row in result['results']],
                         [(True, True), (True, True), (True, True), (False, False)])
        self.assertEqual([row['position'] for row in result['results'][:3]], [800, 400, 800])
        self.assertTrue(result['reopened'])
        self.assertEqual(result['position'], 600)

    def test_original_browser_handlers_reproduce_premature_menu_dismissal(self):
        result = simulate(patched=False)
        self.assertFalse(result['results'][0]['menubar'])
        self.assertFalse(result['results'][0]['context'])

    def test_other_platforms_and_legacy_pointer_behavior_are_preserved(self):
        for kwargs in ({'android': False}, {'pointers': False}):
            result = simulate(**kwargs)
            self.assertFalse(result['results'][0]['menubar'])
            self.assertFalse(result['results'][0]['context'])
        result = simulate(android=False, ios=True)
        self.assertTrue(all(row['menubar'] and row['context'] for row in result['results']))

    def test_repeat_patch_is_identical_and_altered_handlers_are_rejected(self):
        patched = HOOK['patch'](FIXTURE)
        self.assertEqual(HOOK['patch'](patched), patched)
        for altered in (patched.replace('sameWidth)', '!sameWidth)'), patched.replace(HOOK['END'], '', 1),
                        patched + HOOK['END']):
            with self.assertRaises(ValueError):
                HOOK['patch'](altered)

    def test_changed_or_ambiguous_handlers_are_rejected(self):
        for source in ('unrelated', FIXTURE + FIXTURE, FIXTURE.replace('.menubar.blur()', '.menubar.close()')):
            with self.assertRaises(ValueError):
                HOOK['patch'](source)


if __name__ == '__main__':
    unittest.main()
