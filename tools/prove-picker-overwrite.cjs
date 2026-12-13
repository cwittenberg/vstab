#!/usr/bin/env node
'use strict';

// The normal remote Save As flow: Escape cancels an overwrite confirmation,
// returns to its file picker, then cancels the picker without saving anything.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const f = require('./feature-proof.cjs');
const root = path.resolve(__dirname, '..');
const output = path.resolve(process.env.VSTAB_OVERWRITE_PROOF || 'artifacts/workbench-input/overwrite');
const marker = 'VSTAB_PICKER_CANCEL_' + Date.now();
const picker = '.quick-input-widget';
const visible = selector => `[...document.querySelectorAll(${JSON.stringify(selector)})].some(e=>e.checkVisibility({checkVisibilityCSS:true})&&e.getBoundingClientRect().height>0)`;
const report = {schema: 1, capturedAt: new Date().toISOString(), checks: {}, screenshots: [],
  method: 'Exact installed Android APK; normal remote New Untitled Text File and Save As commands, real Android Escape, read-only Docker file hashing',
  physicalTabletTested: false, marker};
let c;

function targetFile(filename) {
  // Restrict the destination to an existing regular file in the owned demo
  // project. Docker is used only to inspect files, never to create/change one.
  const script = [
    'import hashlib,json,pathlib,sys',
    'root=pathlib.Path("/home/developer/project").resolve()',
    'requested=sys.argv[1]',
    'candidates=[pathlib.Path(requested)] if requested else [root/"README.md",root/"package.json"]+sorted(root.iterdir())',
    'matches=[p for p in candidates if p.is_file() and not p.is_symlink() and p.resolve().is_relative_to(root)]',
    'assert matches, "No existing regular demo project file is available"',
    'p=matches[0].resolve(); data=p.read_bytes()',
    'print(json.dumps({"path":str(p),"sha256":hashlib.sha256(data).hexdigest(),"bytes":len(data)}))',
  ].join('\n');
  return JSON.parse(execFileSync('docker', ['exec', 'vstab-demo-ssh', 'python3', '-c', script, filename || ''], {encoding: 'utf8'}));
}
async function capture(name) {
  await f.delay(600);
  fs.writeFileSync(path.join(output, name + '.png'), f.adb('exec-out', 'screencap', '-p'));
  report.screenshots.push(name + '.png');
}
async function tabs() {
  return c.evaluate(`Array.from(document.querySelectorAll('.tabs-container .tab'),e=>e.getAttribute('data-resource-name')||e.querySelector('.label-name')?.textContent||e.getAttribute('aria-label')).filter(Boolean)`);
}
async function main() {
  if (!process.argv.includes('--run')) {
    console.log('Prepared nested overwrite cancellation proof. Use --run after emulator handover.');
    return;
  }
  assert.ok(process.env.VSTAB_ANDROID_SERIAL && process.env.VSTAB_CDP_PORT, 'Select the handed-over emulator and CDP port.');
  assert.match(process.env.VSTAB_CANDIDATE_SHA256 || '', /^[a-f0-9]{64}$/, 'Provide the frozen candidate APK hash.');
  fs.mkdirSync(output, {recursive: true});
  const installed = f.adb('shell', 'pm', 'path', 'com.vstab').toString().trim().split('\n')[0].replace(/^package:/, '');
  report.installedApkSha256 = f.adb('shell', 'sha256sum', installed).toString().split(/\s+/)[0];
  assert.equal(report.installedApkSha256, process.env.VSTAB_CANDIDATE_SHA256, 'The installed APK is the frozen candidate.');
  if (process.env.VSTAB_CANDIDATE_APK)
    assert.equal(report.installedApkSha256, createHash('sha256').update(fs.readFileSync(process.env.VSTAB_CANDIDATE_APK)).digest('hex'));
  assert.equal(execFileSync('docker', ['inspect', '--format', '{{.Name}}', 'vstab-demo-ssh'], {encoding: 'utf8'}).trim(), '/vstab-demo-ssh');
  report.target = targetFile(process.env.VSTAB_OVERWRITE_TARGET);
  report.sourceSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
  const pid = f.adb('shell', 'pidof', 'com.vstab').toString().trim().split(/\s/)[0];
  f.adb('forward', 'tcp:' + process.env.VSTAB_CDP_PORT, 'localabstract:webview_devtools_remote_' + pid);
  const targets = await (await fetch('http://127.0.0.1:' + process.env.VSTAB_CDP_PORT + '/json/list')).json();
  const remote = targets.find(target => {
    try { const d = JSON.parse(target.description); return d.visible && d.attached && /^http:\/\/127\.0\.0\.[1-4]:/.test(target.url); }
    catch { return false; }
  });
  assert.ok(remote, 'Begin in the controlled remote SSH workbench.');
  c = await f.CDP.connect(remote.id);
  await c.waitFor(visible('.part.statusbar'), 90000);
  await c.waitFor('document.getElementById("status.host")?.textContent.includes("SSH:")', 30000);
  report.initialUrl = await c.evaluate('location.href');
  report.existingTabs = await tabs();

  await f.command(c, 'File: New Untitled Text File');
  const activeTab = `(()=>{const e=document.querySelector('.tabs-container .tab.active');return e&&(e.getAttribute('data-resource-name')||e.querySelector('.label-name')?.textContent||e.getAttribute('aria-label'))})()`;
  await c.waitFor(`typeof (${activeTab})==='string'&&/Untitled/.test(${activeTab})&&!${JSON.stringify(report.existingTabs)}.includes(${activeTab})`);
  report.proofEditorTab = await c.evaluate(activeTab);
  await c.waitFor(visible('.editor-instance .monaco-editor .view-lines'));
  await c.click('.editor-instance .monaco-editor .view-lines');
  await c.waitFor(`!!document.activeElement?.closest('.monaco-editor')&&(document.activeElement.getAttribute('aria-label')||'').includes(${JSON.stringify(report.proofEditorTab)})`);
  await f.typeKeys(c, marker);
  await c.waitFor(`[...document.querySelectorAll('.editor-instance .monaco-editor .view-lines')].some(e=>e.textContent.includes(${JSON.stringify(marker)}))`);
  report.checks.newSeparateUntitledEditorContainsMarker = true;
  await capture('01-unsaved-proof-editor');

  await f.command(c, 'File: Save As...');
  await c.waitFor(visible(picker));
  await c.waitFor('document.querySelector(".quick-input-title")?.textContent.trim()==="Save As"');
  report.savePickerTitle = await c.evaluate('document.querySelector(".quick-input-title")?.textContent.trim()');
  assert.ok(!/overwrite/i.test(report.savePickerTitle || ''), 'Begin with the Save As file picker.');
  await c.click('.quick-input-widget input');
  await c.key('a', 'KeyA', 65, 2);
  await f.typeKeys(c, report.target.path);
  await c.waitFor(`document.querySelector('.quick-input-widget input')?.value===${JSON.stringify(report.target.path)}`);
  // Let the normal file-picker path resolution finish before accepting it.
  await f.delay(800);
  await c.key('Enter', 'Enter', 13);
  await c.waitFor(`/already exists.*overwrite/i.test(document.querySelector('.quick-input-title')?.textContent||'')`, 20000);
  report.overwriteTitle = await c.evaluate('document.querySelector(".quick-input-title").textContent.trim()');
  assert.ok(report.overwriteTitle.includes(path.posix.basename(report.target.path)));
  report.checks.existingFileRequiresOverwriteConfirmation = true;
  await capture('02-overwrite-confirmation');

  f.adb('shell', 'input', 'keyevent', 'KEYCODE_ESCAPE');
  await c.waitFor(visible(picker));
  await c.waitFor(`document.querySelector('.quick-input-title')?.textContent.trim()===${JSON.stringify(report.savePickerTitle)}`);
  await c.waitFor(`document.querySelector('.quick-input-widget input')?.value===${JSON.stringify(report.target.path)}`);
  assert.equal(targetFile(report.target.path).sha256, report.target.sha256, 'Cancelling overwrite preserves the existing file.');
  report.checks.firstEscapeReturnsToSavePickerWithoutOverwrite = true;
  await capture('03-returned-save-picker');

  f.adb('shell', 'input', 'keyevent', 'KEYCODE_ESCAPE');
  await c.waitFor('!(' + visible(picker) + ')');
  await c.waitFor(`[...document.querySelectorAll('.editor-instance .monaco-editor .view-lines')].some(e=>e.textContent.includes(${JSON.stringify(marker)}))`);
  assert.equal(await c.evaluate('location.href'), report.initialUrl, 'The remote workspace remains open.');
  const afterTabs = await tabs();
  for (const tab of report.existingTabs) assert.ok(afterTabs.includes(tab), 'Preserve the existing editor tab: ' + tab);
  report.checks.secondEscapeClosesSavePickerAndPreservesUnsavedText = true;
  report.checks.previousEditorTabsPreserved = true;
  report.leftProofEditorOpen = true;
  await capture('04-cancelled-unsaved-editor');
}

if (process.argv.includes('--run')) {
  main().then(() => { report.passed = true; }).catch(error => {
    report.error = error.stack; process.exitCode = 1;
  }).finally(async () => {
    if (report.target) {
      try {
        report.after = targetFile(report.target.path);
        report.checks.existingRemoteFileBytesUnchanged = report.after.sha256 === report.target.sha256 && report.after.bytes === report.target.bytes;
        if (!report.checks.existingRemoteFileBytesUnchanged) { report.passed = false; process.exitCode = 1; }
      } catch (error) { report.finalHashError = error.message; report.passed = false; process.exitCode = 1; }
    }
    if (!report.passed && c) { try { await capture('failure'); } catch {} }
    c?.close();
    fs.mkdirSync(output, {recursive: true});
    fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({passed: !!report.passed, output, error: report.error || report.finalHashError}));
  });
} else main();
