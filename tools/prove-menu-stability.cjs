#!/usr/bin/env node
'use strict';
// Exercise the installed Android workbench through actual mouse/menu input.
// The default route models a tablet with a hardware keyboard and no soft IME.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {CDP} = require('./cdp.cjs');

const serial = process.env.VSTAB_ANDROID_SERIAL || 'emulator-5586';
const port = process.env.VSTAB_CDP_PORT || '9236';
process.env.VSTAB_CDP_PORT = port;
const output = path.resolve(process.env.VSTAB_MENU_PROOF || 'artifacts/menu-fix');
const candidate = path.resolve(process.env.VSTAB_CANDIDATE_APK || 'android/app/build/outputs/apk/debug/app-debug.apk');
const executable = process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, 'platform-tools/adb') : 'adb';
const adb = (...args) => execFileSync(executable, ['-s', serial, ...args], {maxBuffer: 16 * 1024 * 1024});
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const menuRoots = `[document,...[...document.querySelectorAll('.shadow-root-host')].map(e=>e.shadowRoot).filter(Boolean)]`;
const visibleMenu = `(${menuRoots}.flatMap(root=>[...root.querySelectorAll('.monaco-menu')]).find(e => e.checkVisibility({checkVisibilityCSS:true}) && e.getBoundingClientRect().height > 0))`;
const labels = `(${menuRoots}.flatMap(root=>[...root.querySelectorAll('.monaco-menu .action-label')]).filter(e => e.checkVisibility({checkVisibilityCSS:true}) && e.getBoundingClientRect().height > 0).map(e => e.textContent.trim()))`;
const obsoleteServerAction = /^(?:stop|close) (?:vs ?code|visual studio(?: code)?) server(?:\.{3}|…)?$/i;
const report = {device: serial, input: 'CDP mouse events on the installed Android WebView; hardware keyboard setting',
  physicalXiaomiTested: false, checks: [], menuSamples: [], keyboardChecks: []};
let c;

function capture(name) {
  const file = path.join(output, name + '.png');
  fs.writeFileSync(file, adb('exec-out', 'screencap', '-p'));
  return file;
}
async function check(name, callback) {
  await callback(); report.checks.push(name); console.log(name);
}
async function hideIme(stage) {
  const shown = () => /\bmInputShown=true\b/.test(adb('shell', 'dumpsys', 'input_method').toString());
  if (shown()) {
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK'); await delay(500);
  }
  if (shown()) {
    // MainActivity's Back callback can return focus to the terminal and reopen
    // the IME. The emulator's keyboard hide button dismisses it directly.
    const size = adb('shell', 'wm', 'size').toString();
    const match = size.match(/Override size: (\d+)x(\d+)/) || size.match(/Physical size: (\d+)x(\d+)/);
    assert.ok(match, 'Android reports screen size for its keyboard hide button');
    adb('shell', 'input', 'tap', '43', String(Number(match[2]) - 23)); await delay(600);
  }
  assert.equal(shown(), false, stage + ': soft keyboard is hidden');
  report.keyboardChecks.push({stage, shown: false, ...(await c.evaluate('({width:innerWidth,height:innerHeight,scale:visualViewport.scale})'))});
}
async function escape() {
  for (let i = 0; i < 3; i++) await c.key('Escape', 'Escape', 27);
  await c.waitFor(`!${visibleMenu}`);
}
async function open(label) {
  await escape();
  if (label === 'Manage') await c.click('a[aria-label="Manage"]');
  else if (await c.evaluate(`document.querySelector('.menubar-menu-button[aria-label=${JSON.stringify(label)}]')?.checkVisibility({checkVisibilityCSS:true})`)) {
    await c.clickText(label, '.menubar-menu-title');
  } else {
    await c.click('.menubar-menu-button[aria-label="More"]'); await hover(label);
  }
  await c.waitFor(`!!${visibleMenu}`);
}
async function stable(label, resize = false) {
  await c.evaluate(`globalThis.__menuProofRoot = ${visibleMenu}`);
  const started = Date.now();
  if (resize) await c.evaluate(`window.dispatchEvent(new Event('resize'))`);
  const samples = [];
  for (const at of [0, 400, 1200, 3600]) {
    await delay(Math.max(0, started + at - Date.now()));
    const sample = await c.evaluate(`({width:innerWidth,height:innerHeight,
      connected:__menuProofRoot.isConnected, visible:__menuProofRoot.checkVisibility({checkVisibilityCSS:true}),labels:${labels}})`);
    sample.elapsedMs = Date.now() - started;
    assert.ok(sample.connected && sample.visible && sample.labels.length,
      label + ': original menu remains open after ' + sample.elapsedMs + 'ms');
    samples.push(sample);
  }
  report.menuSamples.push({menu: label, syntheticResize: resize, samples});
}
async function hover(label) {
  await c.waitFor(`${labels}.includes(${JSON.stringify(label)})`);
  const point = await c.evaluate(`(() => {
    const e = ${menuRoots}.flatMap(root=>[...root.querySelectorAll('.monaco-menu .action-label')]).find(e => e.textContent.trim() === ${JSON.stringify(label)} && e.checkVisibility({checkVisibilityCSS:true}));
    if (!e) throw Error('Missing menu item: ' + ${JSON.stringify(label)});
    const r=e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`);
  await c.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...point});
}
async function appearance() {
  await open('View'); await hover('Appearance');
  await c.waitFor(`${labels}.includes('Reset Zoom')`);
}

(async () => {
  fs.mkdirSync(output, {recursive:true});
  const originalIme = adb('shell', 'settings', 'get', 'secure', 'show_ime_with_hard_keyboard').toString().trim();
  const originalSize = adb('shell', 'wm', 'size').toString();
  let sizeChanged = false, error;
  try {
    const installedPath = adb('shell', 'pm', 'path', 'com.vstab').toString().trim().split('\n')[0].replace(/^package:/, '');
    report.installedApkSha256 = adb('shell', 'run-as', 'com.vstab', 'sha256sum', installedPath).toString().split(/\s/)[0];
    report.sourceApkSha256 = createHash('sha256').update(fs.readFileSync(candidate)).digest('hex');
    assert.equal(report.installedApkSha256, report.sourceApkSha256, 'Proof must use the exact built APK');
    report.package = adb('shell', 'dumpsys', 'package', 'com.vstab').toString().split('\n').filter(line => /versionCode=|versionName=/.test(line)).map(line => line.trim());
    adb('shell', 'settings', 'put', 'secure', 'show_ime_with_hard_keyboard', '0');
    const pid = adb('shell', 'pidof', 'com.vstab').toString().trim();
    adb('forward', 'tcp:' + port, 'localabstract:webview_devtools_remote_' + pid);
    c = await CDP.connect();
    await c.send('Page.enable');
    await c.waitFor('!!document.querySelector(".part.statusbar")', 90000);
    await hideIme('Before primary mouse menus');
    report.nativeBounds = JSON.parse(c.target.description);
    report.softKeyboardDisabled = true;
    report.inputMethodState = adb('shell', 'dumpsys', 'input_method').toString().split('\n').filter(line => /mInputShown=|mImeWindowVis=/.test(line)).map(line => line.trim());
    assert.ok(report.inputMethodState.includes('mInputShown=false'), 'Primary mouse route starts with no soft keyboard');

    if (process.argv.includes('--resume')) {
      const prior = JSON.parse(fs.readFileSync(path.join(output, 'primary-first-run.json')));
      assert.equal(prior.installedApkSha256, report.installedApkSha256, 'Resumed checks must use the same APK');
      report.priorCompletedChecks = {file: 'primary-first-run.json', device: prior.device, checks: prior.checks};
      report.checks.push(...prior.checks); report.menuSamples.push(...prior.menuSamples);
      report.fileMenu = prior.fileMenu;
    } else {
    for (const label of ['File', 'Edit', 'View', 'Manage']) {
      await hideIme('Before ' + label);
      await check(label + ' remains open for 3.6s with no soft keyboard', async () => {
        await open(label); await stable(label);
      });
      await check(label + ' survives an unchanged-viewport resize notification', async () => {
        await stable(label, true);
      });
      if (label === 'File' || label === 'Manage') {
        const items = await c.evaluate(labels);
        assert.ok(!items.some(item => obsoleteServerAction.test(item)), label + ' omits the obsolete server action');
        report[label.toLowerCase() + 'Menu'] = items;
        capture(label.toLowerCase() + '-stable');
      }
      await check(label + ' still dismisses with Escape', escape);
    }
    await check('File has Close Window and no obsolete server action', async () => {
      await open('File'); report.fileMenu = await c.evaluate(labels);
      assert.ok(report.fileMenu.includes('Close Window'));
      assert.ok(!report.fileMenu.some(label => obsoleteServerAction.test(label)));
      capture('file-close-window');
    });
    await check('Clicking outside dismisses a menu', async () => {
      await c.click('.part.statusbar'); await c.waitFor(`!${visibleMenu}`);
    });
    await check('Reapplying the current native zoom leaves an open menu alone', async () => {
      // Ctrl+Numpad0 reaches MainActivity's native zoom handler while focus is
      // in the menu. Repeating reset must not create a resize at the same scale.
      const initial = await c.evaluate('visualViewport.scale');
      adb('shell', 'input', 'keycombination', '113', '70');
      await c.waitFor(`Math.abs(visualViewport.scale - ${initial * 1.2}) < .003`);
      adb('shell', 'input', 'keycombination', '113', '144');
      await c.waitFor('Math.abs(visualViewport.scale - 1) < .003');
      await hideIme('Before native no-op zoom menu');
      await open('File');
      adb('shell', 'input', 'keycombination', '113', '144');
      await stable('File after native no-op zoom');
    });
    }
    await hideIme('Before mouse Appearance submenu');
    if (!process.argv.includes('--close-only')) await check('Appearance submenu remains usable and its zoom action works', async () => {
      const before = await c.evaluate('visualViewport.scale');
      await appearance(); await hover('Zoom In');
      await c.clickText('Zoom In', '.monaco-menu .action-label');
      await c.waitFor(`Math.abs(visualViewport.scale - ${before * 1.2}) < .003`);
      await appearance(); await hover('Zoom Out');
      await c.clickText('Zoom Out', '.monaco-menu .action-label');
      await c.waitFor(`Math.abs(visualViewport.scale - ${before}) < .003`);
    });
    if (process.argv.includes('--width-change')) {
      await check('A real width change dismisses menus', async () => {
        await open('File'); const width = await c.evaluate('innerWidth');
        const size = (originalSize.match(/Override size: (\d+)x(\d+)/) || originalSize.match(/Physical size: (\d+)x(\d+)/));
        assert.ok(size, 'Android reports its current size');
        sizeChanged = true; adb('shell', 'wm', 'size', Math.max(800, Number(size[1]) - 100) + 'x' + size[2]);
        await c.waitFor(`innerWidth !== ${width}`); await c.waitFor(`!${visibleMenu}`);
        report.widthChange = {before: width, after: await c.evaluate('innerWidth')};
        const override = originalSize.match(/Override size: (\d+x\d+)/);
        adb('shell', 'wm', 'size', override ? override[1] : 'reset'); sizeChanged = false;
        await c.waitFor(`innerWidth === ${width}`);
      });
    }
    if (process.argv.includes('--close')) {
      await check('Close Window offers unsaved-file confirmation and Cancel preserves the editor', async () => {
        await escape(); await c.key('n', 'KeyN', 78, 2);
        await c.waitFor('!!document.querySelector(".monaco-editor textarea.inputarea")');
        await c.text('VStab menu close verification: unsaved text');
        await hideIme('Before unsaved Close Window');
        await open('File'); await hover('Close Window'); await c.clickText('Close Window', '.monaco-menu .action-label');
        await c.waitFor(`!!document.querySelector('.monaco-dialog-box')`);
        report.unsavedDialog = await c.evaluate(`document.querySelector('.monaco-dialog-box').innerText`);
        assert.match(report.unsavedDialog, /save|changes/i);
        capture('unsaved-close-confirmation');
        await c.clickText('Cancel', '.monaco-dialog-box button,.monaco-dialog-box .monaco-button');
        await c.waitFor(`!document.querySelector('.monaco-dialog-box')`);
        assert.ok(await c.evaluate(`!!document.querySelector('.monaco-editor .dirty') || !!document.querySelector('.tab.dirty')`), 'Unsaved tab remains after Cancel');
      });
      await check('Close Window finishes the Android window after discarding the test buffer', async () => {
        await open('File'); await hover('Close Window'); await c.clickText('Close Window', '.monaco-menu .action-label');
        await c.waitFor(`!!document.querySelector('.monaco-dialog-box')`);
        const discard = await c.evaluate(`([...document.querySelectorAll('.monaco-dialog-box button,.monaco-dialog-box .monaco-button')].map(e=>e.textContent.trim()).find(x=>/don.t save/i.test(x)))`);
        assert.ok(discard, 'Save dialog provides Don\'t Save');
        await c.clickText(discard, '.monaco-dialog-box button,.monaco-dialog-box .monaco-button');
        const deadline = Date.now() + 15000;
        let active = true;
        while (active && Date.now() < deadline) {
          await delay(300);
          // Chromium can retain a cached WebView target after Activity.finish.
          // The actual Android foreground window determines whether it closed.
          const focus = adb('shell', 'dumpsys', 'window').toString().match(/mCurrentFocus=.*$/m)?.[0] || '';
          active = /com\.vstab\/app\.vstab\.MainActivity/.test(focus);
        }
        assert.equal(active, false, 'Native workbench window has closed');
        capture('closed-window');
      });
    }
  } catch (caught) {
    error = caught; report.error = caught.stack; try {capture('failure');} catch {}
  } finally {
    if (sizeChanged) {
      const override = originalSize.match(/Override size: (\d+x\d+)/);
      adb('shell', 'wm', 'size', override ? override[1] : 'reset');
    }
    if (originalIme === 'null') adb('shell', 'settings', 'delete', 'secure', 'show_ime_with_hard_keyboard');
    else adb('shell', 'settings', 'put', 'secure', 'show_ime_with_hard_keyboard', originalIme);
    c?.close(); report.result = error ? 'failed' : 'passed';
    fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n');
  }
  if (error) throw error;
})().catch(error => { console.error(error); process.exitCode = 1; });
