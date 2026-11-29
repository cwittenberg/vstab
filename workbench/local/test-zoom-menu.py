#!/usr/bin/env python3
"""Exercise native menu registration and fail-closed repeat packaging."""
import json
from pathlib import Path
import runpy
import subprocess
import unittest

HOOK = runpy.run_path(str(Path(__file__).with_name('patch-zoom-menu.py')))
FIXTURE = ('const registry={appendMenuItem:(menu,item)=>items.push({menu,item})};'
           'const menus={MenubarAppearanceMenu:"Appearance"};'
           'registry.appendMenuItem(menus.MenubarAppearanceMenu,{command:{id:"existing"}});'
           'const config=true,element=true;'
           'if(!config||!element)throw new Error("Missing web configuration element");')


class ZoomMenu(unittest.TestCase):
    def test_native_menu_registry_receives_commands_only_for_android_bootstrap(self):
        patched = HOOK['patch'](FIXTURE)
        for enabled in (False, True):
            script = ('const items=[];globalThis.__vstabControlOptions='
                      + ('{messagePorts:new Map([["vstab.android-controls",{}]])}' if enabled else '{}')
                      + ';' + patched + ';console.log(JSON.stringify(items));')
            items = json.loads(subprocess.check_output(['node', '-e', script], text=True))
            self.assertEqual(len(items), 4 if enabled else 1)
            if enabled:
                self.assertEqual([row['item']['command']['id'] for row in items[1:]],
                                 [row[0] for row in HOOK['COMMANDS']])
                self.assertTrue(all(row['menu'] == 'Appearance' for row in items))
                self.assertEqual([row['item']['order'] for row in items[1:]], [1, 2, 3])

    def test_repeat_packaging_is_identical_and_rejects_altered_output(self):
        patched = HOOK['patch'](FIXTURE)
        self.assertEqual(HOOK['patch'](patched), patched)
        for altered in (patched.replace('Zoom In', 'Wrong'), patched + 'altered',
                        patched.replace(HOOK['END'], ''), patched + HOOK['END']):
            with self.assertRaises(ValueError):
                HOOK['patch'](altered)

    def test_changed_or_ambiguous_bootstrap_is_rejected(self):
        for source in ('unrelated', FIXTURE + FIXTURE,
                       FIXTURE.replace('MenubarAppearanceMenu', 'UnknownMenu'),
                       FIXTURE + 'other.appendMenuItem(otherMenus.MenubarAppearanceMenu,{});'):
            with self.assertRaises(ValueError):
                HOOK['patch'](source)


if __name__ == '__main__':
    unittest.main()
