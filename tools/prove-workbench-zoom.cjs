// Exercise the installed APK through Android keyboard input and real VS Code menus.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {CDP} = require('./cdp.cjs');
const output = path.resolve(process.env.VSTAB_ZOOM_PROOF || 'artifacts/workbench-zoom');
const serial = process.env.VSTAB_ANDROID_SERIAL || 'emulator-5586';
const port = process.env.VSTAB_CDP_PORT || '9236';
process.env.VSTAB_CDP_PORT = port;
const executable = process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, 'platform-tools/adb') : 'adb';
const adb = (...args) => execFileSync(executable, ['-s', serial, ...args], {maxBuffer: 16 * 1024 * 1024});
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
fs.mkdirSync(output, {recursive: true});
const measurements = [];
let c;
async function connect() {
  const pid = adb('shell', 'pidof', 'com.vstab').toString().trim();
  adb('forward', 'tcp:' + port, 'localabstract:webview_devtools_remote_' + pid);
  c = await CDP.connect();
  await c.send('Page.enable');
  await c.waitFor('!!document.querySelector(".part.statusbar")', 90000);
  // CDP clicks focus browser DOM, but Android key events need the native
  // WebView focused too, as after an actual user tap.
  const point = await c.evaluate(`(() => {
    const r = document.querySelector('.part.statusbar').getBoundingClientRect();
    return {x: (r.x + r.width / 2) * visualViewport.scale * devicePixelRatio,
      y: (r.y + r.height / 2) * visualViewport.scale * devicePixelRatio};
  })()`);
  const native = JSON.parse(c.target.description);
  adb('shell', 'input', 'tap', String(Math.round(native.screenX + point.x)), String(Math.round(native.screenY + point.y)));
}
async function state(name, expected) {
  await c.waitFor(`Math.abs(visualViewport.scale - ${expected}) < .002`, 15000);
  await delay(300);
  const result = await c.evaluate(`(() => ({
    scale: visualViewport.scale, width: innerWidth, height: innerHeight,
    visibleWidth: visualViewport.width, visibleHeight: visualViewport.height,
    statusbar: document.querySelector('.part.statusbar').getBoundingClientRect().toJSON(),
    focus: document.activeElement?.getAttribute('aria-label'),
    viewport: document.querySelector('meta[name="viewport"]').content
  }))()`);
  assert.ok(Math.abs(result.width - result.visibleWidth) < 2, name + ': workbench fills the visible width');
  assert.ok(Math.abs(result.statusbar.right - result.visibleWidth) < 2, name + ': right edge fits');
  assert.ok(Math.abs(result.statusbar.bottom - result.visibleHeight) < 2, name + ': status bar fits');
  measurements.push({name, ...result});
  console.log(name + ': ' + Math.round(result.scale * 100) + '%');
  return result;
}
async function keys(...codes) { adb('shell', 'input', 'keycombination', ...codes.map(String)); await delay(200); }
function capture(name) { fs.writeFileSync(path.join(output, name + '.png'), adb('exec-out', 'screencap', '-p')); }
async function appearance() {
  for (let i = 0; i < 4; i++) await c.key('Escape', 'Escape', 27);
  async function hover(label) {
    await c.waitFor(`[...document.querySelectorAll('.monaco-menu .action-label')].some(e => e.textContent.trim() === ${JSON.stringify(label)})`);
    const point = await c.evaluate(`(() => {
      const e = [...document.querySelectorAll('.monaco-menu .action-label')].find(e => e.textContent.trim() === ${JSON.stringify(label)});
      const r = e.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2};
    })()`);
    await c.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...point});
  }
  if (await c.evaluate(`document.querySelector('.menubar-menu-button[aria-label="View"]')?.checkVisibility({checkVisibilityCSS:true})`)) {
    await c.clickText('View', '.menubar-menu-title');
  } else {
    await c.click('.menubar-menu-button[aria-label="More"]');
    await hover('View');
  }
  await hover('Appearance');
  await c.waitFor(`[...document.querySelectorAll('.monaco-menu .action-label')].some(e => e.textContent.trim() === 'Reset Zoom' && e.getBoundingClientRect().height > 0)`);
}
async function menu(label) {
  await appearance();
  await clickMenuItem(label);
}
async function clickMenuItem(label) {
  const point = await c.evaluate(`(() => {
    const e = [...document.querySelectorAll('.monaco-menu .action-label')].find(e => e.textContent.trim() === ${JSON.stringify(label)});
    const r = e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`);
  await c.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...point});
  await delay(100);
  await c.clickText(label, '.monaco-menu .action-label');
}
(async () => {
  await connect();
  try {
    await c.key('Escape', 'Escape', 27);
    await keys(113, 144);
    await c.waitFor(`[...document.querySelectorAll('.explorer-folders-view .label-name')].some(e => e.textContent.trim() === 'README.md')`);
    await c.clickText('README.md', '.explorer-folders-view .label-name');
    await c.waitFor(`!!document.querySelector('.monaco-editor[data-uri*="README.md"] .view-lines')`);
    const normal = await state('reset', 1); capture('01-normal');
    await keys(113, 70);
    const larger = await state('ctrl-equals', 1.2); capture('02-zoom-in');
    assert.ok(larger.statusbar.height * larger.scale > normal.statusbar.height * 1.19, 'Workbench chrome scales with editor');
    await keys(113, 59, 70); await state('ctrl-shift-equals', 1.44);
    await keys(113, 69); await state('ctrl-minus', 1.2);
    await keys(113, 69); await state('back-to-normal', 1);
    await keys(113, 69); await state('below-normal', 1 / 1.2); capture('03-zoom-out');
    await keys(113, 157); await state('numpad-add', 1);
    await keys(113, 156); await state('numpad-subtract', 1 / 1.2);
    await keys(113, 144); await state('numpad-reset', 1);
    await menu('Zoom In'); await state('view-menu-zoom-in', 1.2);
    await appearance(); capture('04-view-appearance-menu');
    await clickMenuItem('Zoom Out'); await state('view-menu-zoom-out', 1);
    await menu('Zoom Out'); await state('view-menu-below-normal', 1 / 1.2);
    await menu('Reset Zoom'); await state('view-menu-reset', 1);
    await c.click('.terminal-wrapper.active .xterm-screen');
    await c.waitFor('document.activeElement?.classList.contains("xterm-helper-textarea")');
    await keys(113, 69); await state('terminal-focused-zoom-out', 1 / 1.2);
    await keys(113, 144); await state('terminal-focused-reset', 1);
    // Reload must read the latest saved preference rather than the bundle's first render.
    await keys(113, 70); await state('before-reload', 1.2);
    await c.evaluate('globalThis.__zoomBeforeReload = true');
    const navigated = new Promise(resolve => c.on('Page.frameNavigated', ({frame}) => { if (!frame.parentId) resolve(); }));
    await c.send('Page.reload');
    // WebView's before-unload confirmation is native Android UI rather than
    // the DevTools javascript-dialog implementation.
    await delay(250);
    adb('shell', 'uiautomator', 'dump', '/sdcard/vstab-zoom-reload.xml');
    const dialog = adb('shell', 'cat', '/sdcard/vstab-zoom-reload.xml').toString();
    const leave = dialog.match(/text="LEAVE THIS PAGE"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (leave) adb('shell', 'input', 'tap', String(Math.round((+leave[1] + +leave[3]) / 2)), String(Math.round((+leave[2] + +leave[4]) / 2)));
    await Promise.race([navigated, delay(30000).then(() => {throw new Error('Reload did not navigate');})]);
    await c.waitFor('!globalThis.__zoomBeforeReload && !!document.querySelector(".part.statusbar")', 90000);
    await state('after-reload', 1.2);
    await keys(113, 144); await state('final-reset', 1);
    const apk = adb('shell', 'pm', 'path', 'com.vstab').toString().trim().replace(/^package:/, '');
    const installed = adb('shell', 'run-as', 'com.vstab', 'sha256sum', apk).toString().split(/\s+/)[0];
    const nativeBounds = JSON.parse(c.target.description);
    const report = {device: serial, installedApkSha256: installed, nativeBounds, measurements,
      physicalXiaomiTested: false, input: 'Android input keycombination; actual VS Code View/Appearance menu clicks',
      sourceApkSha256: createHash('sha256').update(fs.readFileSync('android/app/build/outputs/apk/debug/app-debug.apk')).digest('hex')};
    assert.equal(report.installedApkSha256, report.sourceApkSha256);
    fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n');
  } finally { c.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
