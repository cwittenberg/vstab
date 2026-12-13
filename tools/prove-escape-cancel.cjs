#!/usr/bin/env node
'use strict';
// Run against an installed debug APK and a local workspace with an open folder.
// Android's real KEYCODE_ESCAPE is essential: CDP Escape bypasses Activity
// dispatch and therefore cannot reproduce the platform Back fallback.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {CDP, command, delay, typeKeys} = require('./feature-proof.cjs');

const serial = process.env.VSTAB_ANDROID_SERIAL || 'emulator-5584';
const port = process.env.VSTAB_CDP_PORT || '9244';
process.env.VSTAB_CDP_PORT = port;
const output = path.resolve(process.env.VSTAB_ESCAPE_PROOF || 'artifacts/escape-cancel');
const candidate = path.resolve(process.env.VSTAB_CANDIDATE_APK || 'android/app/build/outputs/apk/debug/app-debug.apk');
const executable = process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, 'platform-tools/adb') : 'adb';
const adb = (...args) => execFileSync(executable, ['-s', serial, ...args], {maxBuffer: 16 * 1024 * 1024});
const visible = selector => `([...document.querySelectorAll(${JSON.stringify(selector)})].some(e=>e.checkVisibility({checkVisibilityCSS:true})&&e.getBoundingClientRect().height>0))`;
const nameInput = '.explorer-item-edited input';
const palette = '.quick-input-widget';
const report = {device: serial, input: 'Android input keyevent KEYCODE_ENTER / KEYCODE_ESCAPE; ordinary command-palette and Explorer UI',
  physicalDeviceTested: false, checks: [], screenshots: []};
let c;

function capture(name) {
  fs.writeFileSync(path.join(output, name + '.png'), adb('exec-out', 'screencap', '-p'));
  report.screenshots.push(name + '.png');
}
function assertNoNativeExitDialog(stage) {
  const remote = '/sdcard/vstab-escape-cancel-ui.xml';
  adb('shell', 'uiautomator', 'dump', '--compressed', remote);
  const xml = adb('exec-out', 'cat', remote).toString();
  fs.writeFileSync(path.join(output, stage + '-android-ui.xml'), xml);
  assert.doesNotMatch(xml, /text="(?:Stop Linux|Keep running|Local workspace)"/, stage + ': Escape must not invoke Android workspace exit');
}
async function nativeEscape(stage, expectedToClose) {
  const before = await c.evaluate('globalThis.__vstabKeyboardProof.length');
  adb('shell', 'input', 'keyevent', 'KEYCODE_ESCAPE');
  if (expectedToClose) await c.waitFor('!' + visible(expectedToClose));
  await c.waitFor(`globalThis.__vstabKeyboardProof.length > ${before}`);
  await delay(350);
  const events = await c.evaluate(`globalThis.__vstabKeyboardProof.slice(${before})`);
  assert.ok(events.some(event => event.type === 'keydown' && event.trusted), stage + ': actual Android keydown must reach the workbench');
  assert.ok(events.some(event => event.type === 'keyup' && event.trusted), stage + ': actual Android keyup must reach the workbench');
  assertNoNativeExitDialog(stage);
  assert.equal(await c.evaluate('location.href'), report.initialUrl, stage + ': workspace must remain open');
  assert.ok(await c.evaluate(visible('.part.statusbar')), stage + ': editor must remain visible');
  report.checks.push({stage, passed: true, events});
  capture(stage + '-cancelled');
}

(async () => {
  fs.mkdirSync(output, {recursive: true});
  let error;
  try {
    const installed = adb('shell', 'pm', 'path', 'com.vstab').toString().trim().split('\n')[0].replace(/^package:/, '');
    assert.match(installed, /^\/data\/app\/[A-Za-z0-9_./=+~\-]+\.apk$/);
    report.installedApkSha256 = adb('shell', 'sha256sum', installed).toString().split(/\s/)[0];
    report.sourceApkSha256 = createHash('sha256').update(fs.readFileSync(candidate)).digest('hex');
    assert.equal(report.installedApkSha256, report.sourceApkSha256, 'Proof must run the exact candidate APK');
    const pid = adb('shell', 'pidof', 'com.vstab').toString().trim();
    adb('forward', 'tcp:' + port, 'localabstract:webview_devtools_remote_' + pid);
    c = await CDP.connect();
    await c.waitFor(visible('.part.statusbar'), 90000);
    report.initialUrl = await c.evaluate('location.href');
    report.targetId = c.target.id;
    await c.evaluate(`globalThis.__vstabKeyboardProof=[];for(const type of ['keydown','keyup'])window.addEventListener(type,event=>{
      if(['Escape','Enter'].includes(event.key))queueMicrotask(()=>__vstabKeyboardProof.push({type:event.type,key:event.key,trusted:event.isTrusted,prevented:event.defaultPrevented}));
    },true)`);

    for (const [kind, label] of [['file', 'File: New File...'], ['folder', 'File: New Folder...']]) {
      await command(c, label);
      await c.waitFor(visible(nameInput));
      const committed = 'vstab-enter-' + kind + '-' + Date.now();
      await typeKeys(c, committed);
      assert.equal(await c.evaluate(`document.querySelector(${JSON.stringify(nameInput)}).value`), committed);
      const before = await c.evaluate('globalThis.__vstabKeyboardProof.length');
      adb('shell', 'input', 'keyevent', 'KEYCODE_ENTER');
      await c.waitFor('!' + visible(nameInput));
      await c.waitFor(`[...document.querySelectorAll('.explorer-item .label-name')].some(e=>e.textContent===${JSON.stringify(committed)})`);
      const events = await c.evaluate(`globalThis.__vstabKeyboardProof.slice(${before})`);
      assert.ok(events.some(event => event.type === 'keydown' && event.key === 'Enter' && event.trusted),
        'New ' + kind + ': actual Android Enter must reach the workbench and commit the typed name');
      report.checks.push({stage: 'new-' + kind + '-enter', passed: true, created: committed, events});
      capture('new-' + kind + '-enter');

      await command(c, label);
      await c.waitFor(visible(nameInput));
      assert.ok(await c.evaluate(`document.activeElement?.matches(${JSON.stringify(nameInput)})`), 'New ' + kind + ' name input must have keyboard focus');
      const name = 'vstab-cancel-' + kind + '-' + Date.now();
      await typeKeys(c, name);
      assert.equal(await c.evaluate(`document.querySelector(${JSON.stringify(nameInput)}).value`), name);
      capture('new-' + kind + '-before-escape');
      await nativeEscape('new-' + kind, nameInput);
      assert.equal(await c.evaluate(`([...document.querySelectorAll('.explorer-item .label-name')].some(e=>e.textContent===${JSON.stringify(name)}))`), false,
        'Cancelled ' + kind + ' must not appear in Explorer');
    }

    await c.key('P', 'KeyP', 80, 10);
    await c.waitFor(visible(palette));
    capture('palette-before-escape');
    await nativeEscape('command-palette', palette);
    for (let repeat = 1; repeat <= 3; repeat++) await nativeEscape('bare-escape-' + repeat);
  } catch (caught) {
    error = caught;
    report.error = caught.stack;
    try { capture('failure'); } catch {}
  } finally {
    c?.close();
    report.result = error ? 'failed' : 'passed';
    fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n');
  }
  if (error) throw error;
  console.log('PASS: Android Enter creates files/folders; Escape cancels inputs and palette; repeated bare Escape leaves Linux running');
})().catch(error => { console.error(error); process.exitCode = 1; });
