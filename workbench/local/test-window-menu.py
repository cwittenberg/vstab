#!/usr/bin/env python3
"""Exercise the Android File menu against the real menu registry interface."""
import json
from pathlib import Path
import runpy
import subprocess
import unittest

HOOK = runpy.run_path(str(Path(__file__).with_name('patch-window-menu.py')))
FIXTURE = ('const registry={appendMenuItem:(menu,item)=>items.push({menu,item}),'
           'getMenuItems(menu){return items.filter(row=>row.menu===menu).map(row=>row.item)}};'
           'const menus={MenubarFileMenu:"File"};'
           'registry.appendMenuItem(menus.MenubarFileMenu,{command:{id:"existing",title:"Open File"}});'
           'registry.appendMenuItem(menus.MenubarFileMenu,{command:{id:"old",title:"Stop VS Code Server"}});'
           'const config=true,element=true;'
           'if(!config||!element)throw new Error("Missing web configuration element");')


class WindowMenu(unittest.TestCase):
    def menus(self, enabled, extra=''):
        script = ('const items=[];globalThis.__vstabControlOptions='
                  + ('{messagePorts:new Map([["vstab.android-controls",{}]])}' if enabled else '{}')
                  + ';' + HOOK['patch'](FIXTURE)
                  + ';registry.appendMenuItem("File",{command:{id:"localized",title:{value:"Translated",original:"Stop &VSCode Server"}}});'
                  + 'registry.appendMenuItem("Settings",{command:{id:"late",title:"Stop VS Code Server"}});'
                  + 'registry.appendMenuItem("Settings",{command:{id:"mcp",title:"Stop Server"}});'
                  + extra
                  + 'console.log(JSON.stringify([registry.getMenuItems("File"),registry.getMenuItems("Settings")]));')
        return json.loads(subprocess.check_output(['node', '-e', script], text=True))

    def test_close_is_in_file_and_exact_server_stop_is_omitted_before_and_after_boot(self):
        file, settings = self.menus(True)
        self.assertEqual([item['command']['id'] for item in file], ['existing', 'vstab.window.close'])
        self.assertEqual(file[-1]['command']['title'], 'Close Window')
        self.assertEqual([item['command']['id'] for item in settings], ['mcp'])

    def test_expanded_close_titles_are_removed_and_unrelated_servers_remain(self):
        removed = ['Close Visual Studio Server', 'Close Visual Studio Code Server',
                   'Stop Visual Studio Code Server', 'Close VS Code Server',
                   'Stop VSCode Server...', 'Close Visual Studio Server…']
        preserved = ['Stop Server', 'Close Language Server', 'Stop VS Code Server Logs',
                     'Close Visual Studio Server Settings']
        extra = ''.join('registry.appendMenuItem("File",{command:{id:' + json.dumps(title)
                        + ',title:' + json.dumps(title) + '}});' for title in removed + preserved)
        file, settings = self.menus(True, extra)
        self.assertEqual([item['command']['id'] for item in file],
                         ['existing', 'vstab.window.close'] + preserved)
        self.assertEqual([item['command']['id'] for item in settings], ['mcp'])

    def test_non_android_menus_are_unchanged(self):
        file, settings = self.menus(False)
        self.assertEqual([item['command']['id'] for item in file], ['existing', 'old', 'localized'])
        self.assertEqual([item['command']['id'] for item in settings], ['late', 'mcp'])

    def test_code_server_logout_is_removed_from_all_menus_and_account_signout_remains(self):
        # code-server contributes this to its Home menu and the palette; it
        # can also appear under File in embedded layouts. Query each registry
        # after a late contribution, including a translated command title.
        script = ('const items=[];globalThis.__vstabControlOptions='
                  '{messagePorts:new Map([["vstab.android-controls",{}]])};'
                  'items.push({menu:"File",item:{command:{id:"code-server.logout",title:"Sign out of code-server"}}});'
                  + HOOK['patch'](FIXTURE)
                  + ';for(const menu of ["File","Home","CommandPalette"]){'
                  'registry.appendMenuItem(menu,{command:{id:"code-server.logout",title:{value:"Abmelden",original:"Sign out of code-server"}}});'
                  'registry.appendMenuItem(menu,{command:{id:"github.signOut",title:"Sign Out"}});}'
                  'console.log(JSON.stringify(["File","Home","CommandPalette"].map(menu=>registry.getMenuItems(menu))));')
        menus = json.loads(subprocess.check_output(['node', '-e', script], text=True))
        for menu in menus:
            ids = [item['command']['id'] for item in menu]
            self.assertNotIn('code-server.logout', ids)
            self.assertIn('github.signOut', ids)

    def test_non_android_code_server_logout_remains_available(self):
        file, _ = self.menus(False, 'registry.appendMenuItem("File",{command:{id:"code-server.logout",title:"Sign out of code-server"}});')
        self.assertIn('code-server.logout', [item['command']['id'] for item in file])

    def test_repeat_packaging_is_identical_and_rejects_altered_output(self):
        patched = HOOK['patch'](FIXTURE)
        self.assertEqual(HOOK['patch'](patched), patched)
        for altered in (patched.replace('Close Window', 'Wrong'), patched + 'altered',
                        patched.replace(HOOK['END'], ''), patched + HOOK['END']):
            with self.assertRaises(ValueError):
                HOOK['patch'](altered)

    def test_changed_or_ambiguous_bootstrap_is_rejected(self):
        for source in ('unrelated', FIXTURE + FIXTURE,
                       FIXTURE.replace('MenubarFileMenu', 'UnknownMenu'),
                       FIXTURE + 'other.appendMenuItem(otherMenus.MenubarFileMenu,{});'):
            with self.assertRaises(ValueError):
                HOOK['patch'](source)


if __name__ == '__main__':
    unittest.main()
