#!/usr/bin/env python3
"""Give Android a File close action and omit inapplicable server session actions."""
import hashlib
from pathlib import Path
import re

START = '/*vstab-workbench-window-menu-v2:'
END = '/*vstab-workbench-window-menu-end*/'
BOOTSTRAP = re.compile(r'if\(!\w+\|\|!\w+\)throw new Error\("Missing web configuration element"\);')


def digest(source):
    return hashlib.sha256(source.encode()).hexdigest()


def patch(source):
    if START in source or END in source:
        pattern = re.compile(re.escape(START) + r'([a-f0-9]{64})\*/(.*?)' + re.escape(END), re.DOTALL)
        matches = list(pattern.finditer(source))
        if len(matches) != 1 or source.count(START) != 1 or source.count(END) != 1:
            raise ValueError('The workbench window menu hook is malformed.')
        found = matches[0]
        original = source[:found.start()] + source[found.end():]
        if digest(original) != found[1] or patch(original) != source:
            raise ValueError('The patched workbench window menu differs from its expected output.')
        return source
    aliases = set(re.findall(r'(\w+)\.appendMenuItem\((\w+)\.MenubarFileMenu,', source))
    bootstraps = list(BOOTSTRAP.finditer(source))
    if len(aliases) != 1 or len(bootstraps) != 1:
        raise ValueError('Cannot identify the verified workbench File menu registry and bootstrap.')
    registry, menus = next(iter(aliases))
    # Match the obsolete workbench server action, including its expanded name
    # and the original English title of a localized command. MCP/debugger
    # server controls stay intact.
    # Filtering registry reads covers contributions made before and after boot.
    hook = (START + digest(source) + '*/'
            'if(globalThis.__vstabControlOptions?.messagePorts?.has("vstab.android-controls")){'
            f'const vstabMenuItems={registry}.getMenuItems;'
            f'{registry}.getMenuItems=function(menu){{return vstabMenuItems.call(this,menu).filter(item=>{{'
            # Filter by command identity so translated and late code-server
            # contributions cannot reintroduce logout. Account sign-out
            # commands belong to their providers and remain available.
            'if(item.command?.id==="code-server.logout")return false;'
            'const title=item.command?.title;'
            'return ![title,title?.value,title?.original].some(value=>typeof value==="string"&&'
            '/^(?:stop|close) (?:vs ?code|visual studio(?: code)?) server(?:\\.{3}|…)?$/i'
            '.test(value.replaceAll("&","").trim()));});};'
            f'{registry}.appendMenuItem({menus}.MenubarFileMenu,'
            '{command:{id:"vstab.window.close",title:"Close Window"},group:"z_window",order:1});'
            '}' + END)
    point = bootstraps[0].end()
    return source[:point] + hook + source[point:]


def patch_file(path):
    original = path.read_text()
    result = patch(original)
    path.write_text(result)
    return {'source': 'workbench/local/patch-window-menu.py',
            'sourceSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            'originalSha256': digest(original), 'patchedSha256': digest(result)}
