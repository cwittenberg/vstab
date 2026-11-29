#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const f = require('./feature-proof.cjs');
const output = path.resolve(process.env.VSTAB_PROOF_OUTPUT || 'artifacts/android-fixes/sidebar');
const roots = '[document,...[...document.querySelectorAll(".shadow-root-host")].map(e=>e.shadowRoot).filter(Boolean)]';
const labels = `${roots}.flatMap(root=>[...root.querySelectorAll('.monaco-menu .action-label')]).filter(e=>e.checkVisibility()).map(e=>e.textContent.trim())`;
const report = {checks: {}, input: 'Actual Android WebView mouse/keyboard input; original Android files read through Explorer', physicalDeviceTested: false};
let c;
const delay = f.delay;
async function until(callback, timeout = 90000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const value = await callback(); if (value) return value; await delay(250); }
  throw new Error('Timed out opening the Android folder through the sidebar.');
}
function capture(name) { fs.writeFileSync(path.join(output, name + '.png'), f.adb('exec-out', 'screencap', '-p')); }
async function clickMenu(label) {
  const point = await c.evaluate(`(()=>{const e=${roots}.flatMap(root=>[...root.querySelectorAll('.monaco-menu .action-label')]).find(e=>e.checkVisibility()&&e.textContent.trim()===${JSON.stringify(label)});if(!e)throw Error('Missing menu item');const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await c.send('Input.dispatchMouseEvent', {type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1});
  await c.send('Input.dispatchMouseEvent', {type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1});
}
(async () => {
  fs.mkdirSync(output, {recursive: true});
  const installed = f.adb('shell', 'pm', 'path', 'com.vstab').toString().trim().replace(/^package:/, '');
  report.apkSha256 = f.adb('shell', 'sha256sum', installed).toString().split(/\s/)[0];
  assert.equal(report.apkSha256, process.env.VSTAB_CANDIDATE_SHA256);
  const name = 'VStab-sidebar-' + Date.now(), folder = '/mnt/android/shared/Download/' + name;
  report.androidFolder = '/sdcard/Download/' + name;
  f.adb('shell', 'mkdir', '-p', report.androidFolder);
  f.adb('shell', 'sh', '-c', "'printf %s " + name + ' > ' + report.androidFolder + "/android-proof.txt'");
  c = await f.CDP.connect();
  await c.waitFor('!!document.querySelector(".part.statusbar")');
  assert.equal(await c.evaluate('document.visibilityState'), 'visible');
  await c.key('Escape', 'Escape', 27);
  const header = await c.evaluate(`(()=>{const r=document.querySelector('.part.sidebar .pane-header').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await c.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...header});
  await c.waitFor(`[...document.querySelectorAll('.part.sidebar .pane-header a.codicon-toolbar-more')].some(e=>e.checkVisibility())`, 90000);
  await c.click('.part.sidebar .pane-header a.codicon-toolbar-more');
  await c.waitFor(`${labels}.includes('Add from Android filesystem')`);
  report.folderMenu = await c.evaluate(labels); report.checks.sidebarMenuVisible = true;
  capture('01-folder-menu');
  await clickMenu('Add from Android filesystem');
  await c.waitFor(`document.querySelector('.quick-input-widget input')?.value === '/mnt/android/shared/'`);
  await c.click('.quick-input-widget input'); await c.key('a', 'KeyA', 65, 2);
  await f.typeKeys(c, folder + '/');
  await c.waitFor(`document.querySelector('.quick-input-widget input')?.value === ${JSON.stringify(folder + '/')}`);
  await delay(1500); capture('02-android-folder-picker');
  await c.clickText('Open folder', '.quick-input-widget .monaco-button');
  c.close(); c = null;
  const target = await until(async () => {
    const targets = await (await fetch('http://127.0.0.1:' + process.env.VSTAB_CDP_PORT + '/json/list')).json();
    return targets.find(target => { try {const d=JSON.parse(target.description);return d.visible&&d.attached&&new URL(target.url).searchParams.get('folder')===folder;} catch {return false;} });
  });
  c = await f.CDP.connect(target.id);
  await c.waitFor(`document.body.innerText.includes('android-proof.txt')`, 90000);
  await c.clickText('android-proof.txt', '.explorer-viewlet .label-name');
  await c.waitFor(`document.querySelector('.monaco-editor .view-lines')?.innerText.includes(${JSON.stringify(name)})`);
  report.checks.selectedAndroidFolderOpened = true;
  report.checks.originalAndroidFileOpenedInEditor = true;
  report.url = await c.evaluate('location.href');
  await delay(1000); capture('03-android-folder-open'); report.result = 'passed';
})().catch(error => { report.result = 'failed'; report.error = error.stack; try {capture('failure');} catch {} process.exitCode = 1; })
  .finally(() => {c?.close(); fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify(report));});
