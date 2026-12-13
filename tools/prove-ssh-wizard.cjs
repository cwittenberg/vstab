#!/usr/bin/env node
'use strict';

// Real installed Android app: native SSH form -> Android Files key picker -> native
// Remote SSH connection -> local Linux terminal using the same imported key.
// Requires an explicitly handed-over emulator and the task-owned demo server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const f = require('./feature-proof.cjs');
const root = path.resolve(__dirname, '..');
const output = path.resolve(process.env.VSTAB_WIZARD_PROOF || 'artifacts/ssh-form');
const fixtureKey = path.join(root, '.local/demo/sidebar-keys/plain_ed25519');
const filename = 'vstab-form-test-key';
const host = '10.0.2.2', port = '22227', username = 'developer';
const read = relative => f.adb('exec-out', 'run-as', 'com.vstab', 'cat', relative).toString();
const report = {schema: 1, capturedAt: new Date().toISOString(), checks: {}, screenshots: [],
  method: 'Ordinary VS Code command opens the native SSH form; actual Android typing, Enter/Escape and document picker; native Remote SSH and local Linux integrated terminal',
  limits: ['Actual Android x86_64 emulator; no physical ARM64 hardware qualification.']};
let client;

async function until(callback, timeout = 90000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await callback(); if (value) return value; await f.delay(250); }
  throw new Error('Timed out waiting for the SSH form product flow.');
}
async function capture(name) {
  // Reading DOM readiness can precede Android's compositor showing that frame.
  // Let real WebView/keyboard transitions settle before taking device pixels.
  await f.delay(1200);
  const file = path.join(output, name + '.png');
  fs.writeFileSync(file, f.adb('exec-out', 'screencap', '-p'));
  report.screenshots.push(path.relative(root, file));
}
function nodes() {
  f.adb('shell', 'uiautomator', 'dump', '--compressed', '/sdcard/vstab-ssh-form-ui.xml');
  const xml = f.adb('exec-out', 'cat', '/sdcard/vstab-ssh-form-ui.xml').toString();
  return [...xml.matchAll(/<node\b[^>]*>/g)].map(([node]) => Object.fromEntries(
    [...node.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value])));
}
const descriptions = {host: 'SSH hostname', user: 'SSH username', port: 'SSH port', identity: 'SSH identity file'};
const field = (name, visible = nodes()) => visible.find(node => node['content-desc'] === descriptions[name]);
const nativeKey = key => f.adb('shell', 'input', 'keyevent', key);
async function focused(name) {
  await until(async () => field(name)?.focused === 'true', 15000);
}
async function typeNative(name, value) {
  assert.match(value, /^[A-Za-z0-9_.:-]+$/, 'Proof values must be safe literal Android input text.');
  await focused(name);
  f.adb('shell', 'input', 'keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_A');
  f.adb('shell', 'input', 'text', value);
  assert.equal(field(name)?.text, value, 'Real typing updates the ' + name + ' field.');
}
async function enterNative(name, value, next) {
  await typeNative(name, value); nativeKey('KEYCODE_ENTER'); await focused(next);
}
async function openForm() {
  await f.command(client, 'Remote-SSH: Add New SSH Host...');
  await until(async () => !!field('host'), 30000);
  await focused('host');
}
async function choosePrivateKey() {
  const choose = await until(async () => nodes().find(node => node.text === 'Choose private key…'), 15000);
  tap(choose);
  await until(async () => nodes().some(node => /documentsui/.test(node.package || '')), 30000);
}
function tap(node) {
  const [left, top, right, bottom] = node.bounds.match(/\d+/g).map(Number);
  f.adb('shell', 'input', 'tap', String(Math.round((left + right) / 2)), String(Math.round((top + bottom) / 2)));
}
async function pickAndroidKey() {
  await until(async () => nodes().some(node => /documentsui/.test(node.package || '')), 30000);
  let visible = nodes();
  let key = visible.find(node => node.text === filename);
  if (!key) {
    const drawer = visible.find(node => node['content-desc'] === 'Show roots');
    if (drawer) { tap(drawer); await f.delay(300); visible = nodes(); }
    const downloads = visible.find(node => node.text === 'Downloads');
    assert.ok(downloads, 'The real Android picker exposes Downloads.');
    tap(downloads);
    key = await until(async () => nodes().find(node => node.text === filename), 30000);
  }
  await capture('04-android-key-picker');
  tap(key);
}
async function connectVisibleTarget(remote) {
  client?.close(); client = null;
  const target = await until(async () => {
    const targets = await (await fetch('http://127.0.0.1:' + process.env.VSTAB_CDP_PORT + '/json/list')).json();
    return targets.find(target => {
      try {
        const description = JSON.parse(target.description);
        return description.visible && description.attached && (remote ? /^http:\/\/127\.0\.0\.[1-4]:/.test(target.url) : new URL(target.url).hostname === 'localhost');
      } catch { return false; }
    });
  });
  client = await f.CDP.connect(target.id);
  await client.waitFor('!!document.querySelector(".part.statusbar")', 90000);
}

async function main() {
  if (!process.argv.includes('--run')) { console.log('Prepared native SSH form proof. Use --run after emulator handover.'); return; }
  assert.ok(process.env.VSTAB_ANDROID_SERIAL && process.env.VSTAB_CDP_PORT, 'Select the owned emulator and CDP port.');
  assert.match(process.env.VSTAB_CANDIDATE_SHA256 || '', /^[a-f0-9]{64}$/, 'Provide the frozen installed APK hash.');
  assert.equal(execFileSync('docker', ['inspect', '--format', '{{.Name}}', 'vstab-demo-ssh'], {encoding: 'utf8'}).trim(), '/vstab-demo-ssh');
  const fixturePublicKey = fs.readFileSync(fixtureKey + '.pub', 'utf8').trim().split(/\s+/).slice(0, 2).join(' ');
  fs.mkdirSync(output, {recursive: true});
  const apk = f.adb('shell', 'pm', 'path', 'com.vstab').toString().trim().split('\n')[0].replace(/^package:/, '');
  report.apkSha256 = f.adb('shell', 'sha256sum', apk).toString().split(/\s+/)[0];
  assert.equal(report.apkSha256, process.env.VSTAB_CANDIDATE_SHA256);
  report.emulator = process.env.VSTAB_ANDROID_SERIAL;
  if (process.argv.includes('--resume-connected') || process.argv.includes('--resume-local')) {
    const previous = JSON.parse(fs.readFileSync(path.join(output, 'proof.json'), 'utf8'));
    assert.equal(previous.apkSha256, report.apkSha256, 'Resume only the same installed candidate.');
    assert.equal(previous.checks.nativeSshConnectionUsesSelectedKey, true);
    Object.assign(report, previous);
    report.retriedHarnessStep = report.error;
    delete report.error;
    if (process.argv.includes('--resume-local')) {
      await connectVisibleTarget(false);
      await verifyLocalKey(report.identityFile, fixturePublicKey);
    } else {
      await connectVisibleTarget(true);
      await finishFromConnected(report.identityFile, fixturePublicKey);
    }
    return;
  }
  f.adb('push', fixtureKey, '/sdcard/Download/' + filename);
  f.adb('reverse', 'tcp:' + port, 'tcp:' + port); // Controlled nested guest network fixture.
  client = await f.CDP.connect();
  assert.equal(await client.evaluate('location.hostname'), 'localhost', 'Begin in the local Linux workspace.');
  // A fresh Linux boot renders the shell before its first-party extension
  // contributes commands. Open the palette once that visible UI is present.
  await client.waitFor(`[...document.querySelectorAll('[aria-label]')].some(e => /Remote Explorer/.test(e.getAttribute('aria-label')))`, 180000);
  const previousConfig = read('files/home/.ssh/config');
  const initialUrl = await client.evaluate('location.href');
  await openForm();
  await capture('01-ssh-host-form');
  await typeNative('host', host);
  nativeKey('KEYCODE_ESCAPE');
  await until(async () => !field('host'), 15000);
  assert.equal(read('files/home/.ssh/config'), previousConfig, 'Escape cancels without writing a host.');
  assert.equal(await client.evaluate('location.href'), initialUrl, 'Escape keeps the current workspace.');
  assert.ok(!nodes().some(node => /^(Stop Linux|Keep running|Local workspace)$/.test(node.text || '')),
    'Escape never opens a Linux stop/exit confirmation.');
  report.checks.nativeEscapeCancelsFormWithoutSavingOrLeavingLinux = true;
  await capture('02-escape-cancelled');
  await openForm();
  await enterNative('host', host, 'user');
  await enterNative('user', username, 'port');
  await enterNative('port', port, 'identity');
  report.checks.realAndroidTypingAndEnterMoveThroughFields = true;
  await choosePrivateKey();
  nativeKey('KEYCODE_BACK');
  await until(async () => !!field('host'), 30000);
  let answers = nodes();
  assert.equal(field('host', answers)?.text, host);
  assert.equal(field('user', answers)?.text, username);
  assert.equal(field('port', answers)?.text, port);
  assert.equal(read('files/home/.ssh/config'), previousConfig, 'Cancelling the key picker does not save an incomplete host.');
  report.checks.androidPickerCancelPreservesAllFormAnswers = true;
  await capture('03-picker-cancel-preserved');
  await choosePrivateKey();
  await pickAndroidKey();
  const selectedIdentity = await until(async () => {
    const selected = field('identity');
    return selected && /^~\/\.ssh\/keys\/[A-Za-z0-9-]+\.key$/.test(selected.text) ? selected.text : null;
  }, 30000);
  await focused('identity');
  assert.equal(read('files/home/.ssh/config'), previousConfig, 'Importing a key waits for explicit Add Host submission.');
  report.selectedIdentityVisibleInForm = selectedIdentity;
  await capture('05-identity-file-selected');
  nativeKey('KEYCODE_ENTER');
  await until(async () => read('files/home/.ssh/config') !== previousConfig, 30000);
  const configuration = read('files/home/.ssh/config');
  const previousAliases = new Set([...previousConfig.matchAll(/^Host\s+"?([^"\s]+)"?/gm)].map(match => match[1]));
  const added = [...configuration.matchAll(/^Host\s+"?([^"\s]+)"?\n([\s\S]*?)(?=^Host\s|$(?![\s\S]))/gm)]
    .find(match => !previousAliases.has(match[1]));
  assert.ok(added, 'Enter on IdentityFile adds one SSH config host after key selection.');
  report.checks.nativeEnterSubmitsForm = true;
  report.alias = added[1];
  const identity = added[2].match(/IdentityFile\s+"(~\/\.ssh\/keys\/[A-Za-z0-9-]+\.key)"/);
  assert.ok(identity, 'Host config points to the private imported key.');
  assert.equal(identity[1], selectedIdentity, 'The selected visible IdentityFile is the key saved in config.');
  assert.match(added[2], /Port\s+"?22227"?/);
  assert.match(added[2], /User\s+"?developer"?/);
  assert.match(added[2], /IdentitiesOnly\s+"?yes"?/);
  report.identityFile = identity[1];
  const keyBytes = f.adb('exec-out', 'run-as', 'com.vstab', 'cat', 'files/home/' + identity[1].slice(2));
  assert.equal(crypto.createHash('sha256').update(keyBytes).digest('hex'), crypto.createHash('sha256').update(fs.readFileSync(fixtureKey)).digest('hex'));
  report.checks.keySelectedInRealAndroidPickerAndImportedWithoutChangingBytes = true;
  await capture('06-host-added');
  await f.command(client, 'Remote-SSH: Connect to Host...');
  await client.waitFor(`[...document.querySelectorAll('.quick-input-widget .label-name')].some(e=>e.textContent.trim()===${JSON.stringify(report.alias)})`);
  await client.clickText(report.alias, '.quick-input-widget .label-name');
  const fingerprint = execFileSync('ssh-keygen', ['-lf', path.join(root, '.local/demo/known_hosts')], {encoding: 'utf8'}).match(/SHA256:[A-Za-z0-9+/]+/)[0];
  await until(async () => {
    const targets = await (await fetch('http://127.0.0.1:' + process.env.VSTAB_CDP_PORT + '/json/list')).json();
    if (targets.some(target => { try { const d = JSON.parse(target.description); return d.visible && d.attached && /^http:\/\/127\.0\.0\.[1-4]:/.test(target.url); } catch { return false; } })) return true;
    const dialog = await client.evaluate('document.querySelector(".monaco-dialog-box")?.innerText || ""');
    if (dialog.includes('Compare this SHA-256 fingerprint')) {
      assert.ok(dialog.includes(fingerprint), 'Trust only the independent controlled host fingerprint.');
      await client.clickText('Continue', '.monaco-dialog-box .monaco-button');
    }
    const password = await client.evaluate('!!document.querySelector(".quick-input-widget input[type=password]")?.checkVisibility({checkVisibilityCSS:true})');
    assert.equal(password, false, 'The chosen unencrypted key authenticates without a password.');
    return false;
  }, 180000);
  await connectVisibleTarget(true);
  report.checks.nativeSshConnectionUsesSelectedKey = true;
  await capture('07-connected');
  await finishFromConnected(identity[1], fixturePublicKey);
}

async function finishFromConnected(identityFile, fixturePublicKey) {
  await client.waitFor(`[...document.querySelectorAll('[aria-label]')].some(e => /Remote Explorer/.test(e.getAttribute('aria-label')))`, 180000);
  await f.delay(1200);
  await f.command(client, 'Remote-SSH: Close Remote Connection');
  await connectVisibleTarget(false);
  await f.command(client, 'Terminal: Create New Terminal');
  await f.delay(1000);
  const trust = await client.evaluate(`[...document.querySelectorAll('.monaco-dialog-box .monaco-button')].find(e => /Trust (?:Workspace|Folder).*Continue/.test(e.textContent) && e.checkVisibility({checkVisibilityCSS:true}))?.textContent.trim()`);
  if (trust) await client.clickText(trust, '.monaco-dialog-box .monaco-button');
  if (await client.evaluate(`[...document.querySelectorAll('.xterm-screen a')].some(e => e.textContent === "Don't show this again" && e.checkVisibility({checkVisibilityCSS:true}))`))
    await client.clickText("Don't show this again", '.xterm-screen a');
  await verifyLocalKey(identityFile, fixturePublicKey);
}

async function verifyLocalKey(identityFile, fixturePublicKey) {
  await client.waitFor('!!document.querySelector(".terminal-wrapper.active .xterm-screen")');
  await client.waitFor('/^dev@vstab-linux:[^\\n]*\\$\\s*$/m.test(document.querySelector(".terminal-wrapper.active")?.innerText || "")', 90000);
  await f.delay(1500);
  const marker = 'vstab-form-linux-' + Date.now();
  report.linuxOutputFile = marker + '.txt';
  const command = `ssh-keygen -y -f ${identityFile} > ~/.ssh/${marker}.pub && ssh -oBatchMode=yes -oStrictHostKeyChecking=yes ${report.alias} 'printf ${marker}' > ~/.ssh/${marker}.txt`;
  await client.click('.terminal-wrapper.active .xterm-screen');
  await client.waitFor('document.activeElement?.classList.contains("xterm-helper-textarea")');
  f.adb('shell', 'input', 'keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_C');
  await f.delay(300);
  // Individual Android key events model physical typing. `input text` on a
  // whole command injects an unrealistically simultaneous burst into WebView.
  for (const character of command) {
    const inputText = character === ' ' ? '%s' : character;
    const shellQuoted = "'" + inputText.replaceAll("'", "'\\''") + "'";
    f.adb('shell', 'input', 'text', shellQuoted);
  }
  nativeKey('KEYCODE_ENTER');
  await until(async () => { try { return read('files/home/.ssh/' + marker + '.txt') === marker; } catch { return false; } }, 60000);
  const linuxPublicKey = read('files/home/.ssh/' + marker + '.pub').trim().split(/\s+/).slice(0, 2).join(' ');
  assert.equal(linuxPublicKey, fixturePublicKey, 'Linux can open and parse the same selected private key.');
  report.checks.sameKeyReadableAndAuthenticatesFromLocalLinuxTerminal = true;
  await capture('08-linux-terminal-key');
  fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({passed: true, output, apkSha256: report.apkSha256, checks: report.checks}));
}

main().catch(async error => {
  report.error = error.stack || error.message;
  try { fs.mkdirSync(output, {recursive: true}); await capture('failure'); fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n'); } catch { }
  console.error(error.stack || error.message); process.exitCode = 1;
}).finally(() => client?.close());
