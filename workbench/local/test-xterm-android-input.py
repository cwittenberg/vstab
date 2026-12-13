#!/usr/bin/env python3
"""Exercise pinned xterm handlers with Android commitText event ordering."""
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest

DIRECTORY = Path(__file__).parent
HOOK = runpy.run_path(str(DIRECTORY / 'patch-xterm-android-input.py'))
FIXTURE = (DIRECTORY / 'fixtures/xterm-android-input.cjs').read_text()


def simulate(program, *, fixture=FIXTURE, patched=True, android=True, screen_reader=False):
    source = HOOK['patch'](fixture) if patched else fixture
    script = '''
const timers=[];
const window={setTimeout(callback){timers.push(callback);return timers.length}};
const setTimeout=window.setTimeout;
const flush=()=>{while(timers.length)timers.shift()();};
const textarea={value:'',selectionStart:0,selectionEnd:0,
  ownerDocument:{defaultView:{navigator:{userAgent:ANDROID?'Android':'Linux'}}}};
SOURCE
const terminal=new Terminal(textarea),helper=terminal._compositionHelper;
terminal.optionsService.rawOptions.screenReaderMode=SCREEN_READER;
function commit(text,{timerFirst=true,keyupFirst=false,type='insertText',value}={}){
  terminal.keydown();
  if(timerFirst)flush();
  if(keyupFirst)terminal.keyup();
  textarea.value=value===undefined?textarea.value+text:value;
  textarea.selectionStart=textarea.selectionEnd=textarea.value.length;
  terminal._inputEvent({data:text,inputType:type,composed:true,isComposing:false});
  if(!keyupFirst)terminal.keyup();
  flush();
}
PROGRAM
'''.replace('ANDROID', json.dumps(android)).replace('SCREEN_READER', json.dumps(screen_reader))
    script = script.replace('SOURCE', source).replace('PROGRAM', program)
    return json.loads(subprocess.check_output(['node', '-e', script], text=True))


class AndroidTerminalInput(unittest.TestCase):
    fixture = FIXTURE

    def simulate(self, program, **options):
        return simulate(program, fixture=self.fixture, **options)

    def test_original_loses_commit_when_timer_precedes_android_text_mutation(self):
        result = self.simulate("commit('a');console.log(JSON.stringify(helper.sent));", patched=False)
        self.assertEqual(result, [])
        self.assertEqual(self.simulate("commit('a');console.log(JSON.stringify(helper.sent));"), ['a'])

    def test_input_before_or_after_keyup_delivers_exactly_once(self):
        for keyup_first in (False, True):
            result = self.simulate("commit('a',{keyupFirst:KEYUP});console.log(JSON.stringify(helper.sent));"
                              .replace('KEYUP', json.dumps(keyup_first)))
            self.assertEqual(result, ['a'])

    def test_timer_after_input_also_has_no_duplicate(self):
        for keyup_first in (False, True):
            result = self.simulate("commit('x',{timerFirst:false,keyupFirst:KEYUP});console.log(JSON.stringify(helper.sent));"
                              .replace('KEYUP', json.dumps(keyup_first)))
            self.assertEqual(result, ['x'])

    def test_fast_consecutive_and_repeated_letters_are_complete(self):
        expected = 'abcdefghijklmnopqrstuvwxyz' * 3 + 'sssssshhhhhaaaa'
        result = self.simulate("for(const [index,key] of Array.from(EXPECTED).entries())commit(key,{keyupFirst:!!(index%2)});"
                          "console.log(JSON.stringify(helper.sent.join('')));".replace('EXPECTED', json.dumps(expected)))
        self.assertEqual(result, expected)

    def test_screen_reader_mode_receives_android_commits_once(self):
        for keyup_first in (False, True):
            self.assertEqual(self.simulate("commit('hi',{keyupFirst:KEYUP});console.log(JSON.stringify(helper.sent));"
                                      .replace('KEYUP', json.dumps(keyup_first)), screen_reader=True), ['hi'])

    def test_backspace_and_replacement_follow_original_delta_rules(self):
        result = self.simulate("""
commit('ab');commit(null,{type:'deleteContentBackward',value:'a'});
commit('long',{type:'insertReplacementText',value:'long'});
commit('same',{type:'insertReplacementText',value:'same'});
commit(null,{type:'deleteContentForward',value:'sam'});
console.log(JSON.stringify(helper.sent));
""")
        self.assertEqual(result, ['ab', '\x7f', 'long', 'same', '\x7f'])

    def test_pending_commit_clears_on_next_key_and_dispose(self):
        result = self.simulate("""
terminal.keydown();terminal.keydown(65);
const afterNormal=helper.__vstabAndroidInput===undefined;
terminal.keyup();terminal.keydown();terminal.keydown();
textarea.value='b';terminal._inputEvent({data:'b',inputType:'insertText',composed:true});
terminal.keydown();terminal.dispose();
console.log(JSON.stringify({afterNormal,disposed:helper.__vstabAndroidInput===undefined,sent:helper.sent}));
""")
        self.assertEqual(result, {'afterNormal': True, 'disposed': True, 'sent': ['b']})

    def test_japanese_composition_keeps_its_existing_start_update_end_flow(self):
        program = """
terminal.keydown();helper.compositionstart();
terminal.keydown();textarea.value='に';helper.compositionupdate({data:'に'});
terminal._inputEvent({data:'に',inputType:'insertCompositionText',composed:true,isComposing:true});flush();
terminal.keydown();textarea.value='日本';helper.compositionupdate({data:'日本'});
terminal._inputEvent({data:'日本',inputType:'insertCompositionText',composed:true,isComposing:true});flush();
helper.compositionend();flush();terminal.keyup();
console.log(JSON.stringify(helper.sent));
"""
        self.assertEqual(self.simulate(program), ['日本'])
        self.assertEqual(self.simulate(program, patched=False), ['日本'])

    def test_desktop_polling_and_ordinary_input_are_unchanged(self):
        for patched in (False, True):
            self.assertEqual(self.simulate("commit('a',{timerFirst:false});console.log(JSON.stringify(helper.sent));",
                                      patched=patched, android=False), ['a'])
            self.assertEqual(self.simulate("terminal._inputEvent({data:'emoji',inputType:'insertText',composed:false});"
                                      "console.log(JSON.stringify(helper.sent));", patched=patched), ['emoji'])

    def test_repeat_patch_is_identical_and_changed_hooks_fail_closed(self):
        patched = HOOK['patch'](self.fixture)
        self.assertEqual(HOOK['patch'](patched), patched)
        for altered in (patched.replace('return true;', 'return false;', 1), patched.replace(HOOK['END'], '', 1),
                        self.fixture + self.fixture, self.fixture.replace('window.setTimeout(', 'window.requestAnimationFrame(')):
            with self.assertRaises(ValueError):
                HOOK['patch'](altered)

    def test_packaging_rejects_an_unpinned_module(self):
        with tempfile.TemporaryDirectory() as directory:
            module = Path(directory) / 'xterm.mjs'; module.write_text(FIXTURE)
            with self.assertRaises(ValueError):
                HOOK['patch_file'](module)
            self.assertEqual(module.read_text(), FIXTURE)

    @unittest.skipUnless(os.environ.get('VSTAB_XTERM_MODULE'), 'Set VSTAB_XTERM_MODULE for pinned module packaging validation.')
    def test_exact_pinned_module_patch_metadata_and_javascript_syntax(self):
        with tempfile.TemporaryDirectory() as directory:
            name = 'xterm.js' if self.fixture is not FIXTURE else 'xterm.mjs'
            module = Path(directory) / name
            module.write_bytes(Path(os.environ['VSTAB_XTERM_MODULE']).with_suffix(Path(name).suffix).read_bytes())
            metadata = HOOK['patch_file'](module)
            self.assertEqual(metadata['upstreamSha256'], HOOK['UPSTREAM_SHA256_BY_TARGET'][metadata['target']])
            self.assertTrue(metadata['target'].endswith('/' + name))
            self.assertNotEqual(metadata['originalSha256'], metadata['patchedSha256'])
            patched = module.read_bytes()
            self.assertEqual(HOOK['patch_file'](module)['patchedSha256'], metadata['patchedSha256'])
            self.assertEqual(module.read_bytes(), patched)
            subprocess.run(['node', '--check', str(module)], check=True)


class AndroidTerminalInputUmd(AndroidTerminalInput):
    fixture = (DIRECTORY / 'fixtures/xterm-android-input-umd.cjs').read_text()


if __name__ == '__main__':
    unittest.main()
