#!/usr/bin/env node
'use strict';

// Verify the installed APK through ordinary VS Code UI and Android input.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const f = require('./feature-proof.cjs');
const output = path.resolve(process.env.VSTAB_INPUT_PROOF || 'artifacts/workbench-input/local');
const candidate = path.resolve(process.env.VSTAB_CANDIDATE_APK || 'android/app/build/outputs/apk/debug/app-debug.apk');
const report = {schema: 1, checks: [], screenshots: [], physicalTabletTested: false,
  sourceSha256: createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'),
  method: 'Installed Android x86_64 APK; native taps, KEYCODE_ESCAPE and hardware typing; mouse and touch CDP input in the actual WebView'};
const visible = selector => `[...document.querySelectorAll(${JSON.stringify(selector)})].some(e=>e.checkVisibility({checkVisibilityCSS:true})&&e.getBoundingClientRect().height>0)`;
const picker = '.quick-input-widget';
let c;
function capture(name) {
  fs.writeFileSync(path.join(output, name + '.png'), f.adb('exec-out', 'screencap', '-p'));
  report.screenshots.push(name + '.png');
}
function passed(name, details = {}) { report.checks.push({name, passed: true, ...details}); console.log('PASS: ' + name); }
async function nativeTap(selector) {
  const point = await c.evaluate(`(()=>{const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.checkVisibility({checkVisibilityCSS:true})&&e.getBoundingClientRect().height>0);if(!e)throw Error('No tap target');const r=e.getBoundingClientRect();return{x:(r.x+r.width/2)*visualViewport.scale*devicePixelRatio,y:(r.y+r.height/2)*visualViewport.scale*devicePixelRatio};})()`);
  // Query the live target bounds: system insets may have changed since connect.
  const targets = await (await fetch('http://127.0.0.1:' + process.env.VSTAB_CDP_PORT + '/json/list')).json();
  const bounds = JSON.parse(targets.find(target => target.id === c.target.id).description);
  f.adb('shell', 'input', 'tap', String(Math.round(bounds.screenX + point.x)), String(Math.round(bounds.screenY + point.y)));
  await f.delay(300);
}
async function noIme(name) {
  await f.delay(500);
  const state = f.adb('shell', 'dumpsys', 'input_method').toString();
  assert.match(state, /mInputShown=false/, name + ': IME stays hidden even with show_ime_with_hard_keyboard enabled');
  const dimensions = await c.evaluate('({width:innerWidth,height:innerHeight,visibleHeight:visualViewport.height})');
  assert.ok(Math.abs(dimensions.height - dimensions.visibleHeight) < 2, name + ': no keyboard viewport shrink');
  passed(name + '-no-soft-keyboard', dimensions);
}
async function nativeEscape(name) {
  const before = await c.evaluate('__vstabInputEvents.length');
  f.adb('shell', 'input', 'keyevent', 'KEYCODE_ESCAPE');
  try { await c.waitFor('!(' + visible(picker) + ')', 10000); }
  catch (error) {
    report.escapeFailure = await c.evaluate(`({title:document.querySelector('.quick-input-title')?.textContent,
      focus:document.activeElement?.getAttribute('aria-label'),events:__vstabInputEvents.slice(${before}),
      overlays:[...document.querySelectorAll('.monaco-dialog-modal-block,.monaco-menu-container')].map(e=>({
        classes:e.className,rect:e.getBoundingClientRect().toJSON(),display:getComputedStyle(e).display,
        visibility:getComputedStyle(e).visibility,opacity:getComputedStyle(e).opacity}))})`);
    throw error;
  }
  await f.delay(150);
  const events = await c.evaluate(`__vstabInputEvents.slice(${before})`);
  assert.ok(events.some(event => event.key === 'Escape' && event.type === 'keydown' && event.trusted), name + ': native Escape keydown reaches the workbench');
  assert.ok(events.some(event => event.key === 'Escape' && event.type === 'keyup' && event.trusted), name + ': native Escape keyup reaches the workbench');
  assert.equal(await c.evaluate('location.href'), report.initialUrl, name + ': cancellation keeps the workspace');
  passed(name, {events});
}
async function openPicker(command, title) {
  await f.command(c, command);
  await c.waitFor(visible(picker));
  if (title) await c.waitFor(`document.querySelector('.quick-input-title')?.textContent.trim() === ${JSON.stringify(title)}`);
  await c.click('.quick-input-widget input');
}
async function outside(kind) {
  // A blank area of the status bar has no input to receive focus. Explicit
  // pointer cancellation must work even if the browser keeps the old focus.
  const point = await c.evaluate(`(()=>{const r=document.querySelector('.part.statusbar').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  if (kind === 'touch') {
    await c.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [{...point, id: 1}]});
    await c.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
  } else {
    await c.send('Input.dispatchMouseEvent', {type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1});
    await c.send('Input.dispatchMouseEvent', {type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1});
  }
  await c.waitFor('!(' + visible(picker) + ')', 10000);
}
async function inputField(name, selector, text, renderedSelector) {
  await c.waitFor(visible(selector));
  // Use the ordinary mouse path for text fields, matching the hardware
  // keyboard/mouse workflow. Android's WebView was natively focused above;
  // subsequent real Android key events still exercise Activity dispatch.
  await c.click(selector);
  await c.waitFor(`document.activeElement?.matches(${JSON.stringify(selector)})`);
  f.adb('shell', 'input', 'text', text);
  await c.waitFor(renderedSelector
    ? `[...document.querySelectorAll(${JSON.stringify(renderedSelector)})].some(e=>e.textContent.includes(${JSON.stringify(text)}))`
    : `document.activeElement?.value?.includes(${JSON.stringify(text)})`);
  passed(name + '-hardware-typing');
  await noIme(name);
  capture(name);
}

(async () => {
  fs.mkdirSync(output, {recursive: true});
  let error;
  try {
    const installed = f.adb('shell', 'pm', 'path', 'com.vstab').toString().trim().split('\n')[0].replace(/^package:/, '');
    report.installedApkSha256 = f.adb('shell', 'sha256sum', installed).toString().split(/\s/)[0];
    report.candidateApkSha256 = createHash('sha256').update(fs.readFileSync(candidate)).digest('hex');
    assert.equal(report.installedApkSha256, report.candidateApkSha256, 'Verify the exact built APK');
    f.adb('shell', 'settings', 'put', 'secure', 'show_ime_with_hard_keyboard', '1');
    const pid = f.adb('shell', 'pidof', 'com.vstab').toString().trim();
    f.adb('forward', 'tcp:' + process.env.VSTAB_CDP_PORT, 'localabstract:webview_devtools_remote_' + pid);
    c = await f.CDP.connect();
    await c.waitFor(visible('.part.statusbar'), 90000);
    report.initialUrl = await c.evaluate('location.href');
    report.configuration = await c.evaluate(`JSON.parse(document.getElementById('vscode-workbench-web-configuration').getAttribute('data-settings')).productConfiguration`);
    assert.equal(report.configuration.logoutEndpoint, undefined);
    await c.evaluate(`globalThis.__vstabInputEvents=[];for(const type of ['keydown','keyup'])window.addEventListener(type,e=>{if(e.key==='Escape')queueMicrotask(()=>__vstabInputEvents.push({type:e.type,key:e.key,trusted:e.isTrusted,prevented:e.defaultPrevented}));},true)`);
    await nativeTap('.part.statusbar');
    for (let i = 0; i < 3; i++) await c.key('Escape', 'Escape', 27);
    await c.clickText('File', '.menubar-menu-title');
    await c.waitFor(visible('.monaco-menu'));
    report.fileMenu = await c.evaluate(`Array.from(document.querySelectorAll('.monaco-menu .action-label'),e=>e.textContent.trim())`);
    assert.ok(report.fileMenu.some(label => /Open Folder/.test(label)));
    assert.ok(!report.fileMenu.some(label => /sign out of code-server/i.test(label)));
    passed('file-menu-has-no-code-server-signout');
    capture('01-file-menu');
    await c.key('Escape', 'Escape', 27);

    for (let repeat = 1; repeat <= 3; repeat++) {
      await openPicker('File: Open Folder...', 'Open Folder');
      if (repeat === 1) {
        await inputField('folder-path', '.quick-input-widget input', 'zz');
        capture('02-folder-before-escape');
      }
      await nativeEscape('open-folder-escape-' + repeat);
    }
    for (const kind of ['mouse', 'touch']) {
      await openPicker('File: Open Folder...', 'Open Folder');
      // Clicking inside must keep the picker open and its path editable.
      await c.click('.quick-input-widget input');
      assert.ok(await c.evaluate(visible(picker)));
      await outside(kind);
      passed('open-folder-outside-' + kind);
    }
    await openPicker('File: Open File...', 'Open File');
    await nativeEscape('open-file-escape');
    await openPicker('File: Open File...', 'Open File');
    await outside('mouse');
    passed('open-file-outside-mouse');
    await c.key('P', 'KeyP', 80, 10);
    await c.waitFor(visible(picker));
    await inputField('command-palette', '.quick-input-widget input', 'zz');
    await nativeEscape('command-palette-escape');
    await c.key('P', 'KeyP', 80, 10);
    await c.waitFor(visible(picker));
    await outside('mouse');
    passed('command-palette-outside-mouse');
    capture('03-dismissed');

    await f.command(c, 'Preferences: Open Settings (UI)');
    await inputField('settings-search', '.settings-editor .settings-header textarea', 'editor', '.settings-editor .settings-header .view-lines');
    await f.command(c, 'Search: Find in Files');
    await inputField('workspace-search', '.search-view .search-widget textarea', 'vstab');
    await f.command(c, 'File: New Untitled Text File');
    await c.waitFor(visible('.editor-instance .monaco-editor .view-lines'));
    await nativeTap('.editor-instance .monaco-editor .view-lines');
    f.adb('shell', 'input', 'text', 'vstab_hardware_editor');
    await c.waitFor(`[...document.querySelectorAll('.editor-instance .monaco-editor .view-lines')].some(e=>e.textContent.includes('vstab_hardware_editor'))`);
    passed('editor-hardware-typing');
    await noIme('editor');
    capture('editor');
    await openPicker('File: Save As...', 'Save As');
    await nativeEscape('save-as-escape-keeps-unsaved-editor');
    assert.ok(await c.evaluate(`[...document.querySelectorAll('.editor-instance .monaco-editor .view-lines')].some(e=>e.textContent.includes('vstab_hardware_editor'))`));
    await f.command(c, 'Terminal: Create New Terminal');
    await c.waitFor(visible('.terminal-wrapper.active .xterm-screen'), 90000);
    await nativeTap('.terminal-wrapper.active .xterm-screen');
    await c.waitFor('document.activeElement?.classList.contains("xterm-helper-textarea")');
    f.adb('shell', 'input', 'text', 'echo%sVSTAB_HARDWARE_OK');
    f.adb('shell', 'input', 'keyevent', 'KEYCODE_ENTER');
    await c.waitFor(`/^VSTAB_HARDWARE_OK\\s*$/m.test(document.querySelector('.terminal-wrapper.active')?.innerText || '')`);
    passed('terminal-hardware-typing');
    await noIme('terminal');
    capture('04-terminal');
    for (let repeat = 1; repeat <= 3; repeat++) f.adb('shell', 'input', 'keyevent', 'KEYCODE_ESCAPE');
    assert.ok(await c.evaluate(visible('.part.statusbar')));
    assert.equal(await c.evaluate('location.href'), report.initialUrl);
    passed('repeated-bare-escape-keeps-workspace-running');
  } catch (caught) {
    error = caught; report.error = caught.stack;
    try { capture('failure'); } catch {}
  } finally {
    c?.close();
    report.result = error ? 'failed' : 'passed';
    fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n');
  }
  if (error) throw error;
})().catch(error => { console.error(error); process.exitCode = 1; });
