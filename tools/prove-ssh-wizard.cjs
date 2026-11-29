#!/usr/bin/env node
'use strict';

// Real installed Android app: SSH wizard -> Android Files key picker -> native
// Remote SSH connection -> local Linux terminal using the same imported key.
// Requires an explicitly handed-over emulator and the task-owned demo server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const f = require('./feature-proof.cjs');
const root = path.resolve(__dirname, '..');
const output = path.resolve(process.env.VSTAB_WIZARD_PROOF || 'artifacts/android-fixes/ssh-wizard');
const fixtureKey = path.join(root, '.local/demo/sidebar-keys/plain_ed25519');
const filename = 'vstab-wizard-test-key';
const host = '10.0.2.2', port = '22227', username = 'developer';
const read = relative => f.adb('exec-out', 'run-as', 'com.vstab', 'cat', relative).toString();
const report = {schema: 1, capturedAt: new Date().toISOString(), checks: {}, screenshots: [],
  method: 'Ordinary VS Code commands and inputs, actual Android document picker, native Remote SSH, and local Linux integrated terminal',
  limits: ['Actual Android x86_64 emulator; no physical ARM64 hardware qualification.']};
let client;

async function until(callback, timeout = 90000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await callback(); if (value) return value; await f.delay(250); }
  throw new Error('Timed out waiting for the SSH wizard product flow.');
}
async function capture(name) {
  // Reading DOM readiness can precede Android's compositor showing that frame.
  // Let real WebView/keyboard transitions settle before taking device pixels.
  await f.delay(1200);
  const file = path.join(output, name + '.png');
  fs.writeFileSync(file, f.adb('exec-out', 'screencap', '-p'));
  report.screenshots.push(path.relative(root, file));
}
async function input(value) {
  await client.click('.quick-input-widget input');
  await client.key('a', 'KeyA', 65, 2); await f.typeKeys(client, value);
  assert.equal(await client.evaluate('document.querySelector(".quick-input-widget input").value'), value);
}
async function enter(value) { await input(value); await client.key('Enter', 'Enter', 13); }
function nodes() {
  f.adb('shell', 'uiautomator', 'dump', '--compressed', '/sdcard/vstab-wizard-ui.xml');
  const xml = f.adb('exec-out', 'cat', '/sdcard/vstab-wizard-ui.xml').toString();
  return [...xml.matchAll(/<node\b[^>]*>/g)].map(([node]) => Object.fromEntries(
    [...node.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value])));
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
  await capture('03-android-key-picker');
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
  if (!process.argv.includes('--run')) { console.log('Prepared SSH wizard proof. Use --run after emulator handover.'); return; }
  assert.ok(process.env.VSTAB_ANDROID_SERIAL && process.env.VSTAB_CDP_PORT, 'Select the owned emulator and CDP port.');
  assert.match(process.env.VSTAB_CANDIDATE_SHA256 || '', /^[a-f0-9]{64}$/, 'Provide the frozen installed APK hash.');
  assert.equal(execFileSync('docker', ['inspect', '--format', '{{.Name}}', 'vstab-demo-ssh'], {encoding: 'utf8'}).trim(), '/vstab-demo-ssh');
  const fixturePublicKey = fs.readFileSync(fixtureKey + '.pub', 'utf8').trim().split(/\s+/).slice(0, 2).join(' ');
  fs.mkdirSync(output, {recursive: true});
  const apk = f.adb('shell', 'pm', 'path', 'com.vstab').toString().trim().split('\n')[0].replace(/^package:/, '');
  report.apkSha256 = f.adb('shell', 'sha256sum', apk).toString().split(/\s+/)[0];
  assert.equal(report.apkSha256, process.env.VSTAB_CANDIDATE_SHA256);
  report.emulator = process.env.VSTAB_ANDROID_SERIAL;
  f.adb('push', fixtureKey, '/sdcard/Download/' + filename);
  f.adb('reverse', 'tcp:' + port, 'tcp:' + port); // Controlled nested guest network fixture.
  client = await f.CDP.connect();
  assert.equal(await client.evaluate('location.hostname'), 'localhost', 'Begin in the local Linux workspace.');
  const previousConfig = read('files/home/.ssh/config');
  await f.command(client, 'Remote-SSH: Add New SSH Host...');
  await client.waitFor('document.querySelector(".quick-input-widget")?.innerText.includes("Hostname or IP address")');
  await capture('01-hostname');
  await enter(host); await enter(username); await enter('22');
  await client.waitFor('document.querySelector(".quick-input-widget")?.innerText.includes("Choose private key from Android")');
  await client.click('.quick-input-widget [aria-label^="Back"]');
  await client.waitFor('document.querySelector(".quick-input-widget")?.innerText.includes("SSH port")');
  assert.equal(await client.evaluate('document.querySelector(".quick-input-widget input").value'), '22');
  await enter(port);
  await client.waitFor('document.querySelector(".quick-input-widget")?.innerText.includes("Choose private key from Android")');
  report.checks.wizardBackPreservesValues = true;
  await capture('02-authentication');
  await client.clickText('Choose private key from Android…', '.quick-input-widget .label-name');
  await pickAndroidKey();
  await until(async () => read('files/home/.ssh/config') !== previousConfig, 30000);
  const configuration = read('files/home/.ssh/config');
  const previousAliases = new Set([...previousConfig.matchAll(/^Host\s+"?([^"\s]+)"?/gm)].map(match => match[1]));
  const added = [...configuration.matchAll(/^Host\s+"?([^"\s]+)"?\n([\s\S]*?)(?=^Host\s|$(?![\s\S]))/gm)]
    .find(match => !previousAliases.has(match[1]));
  assert.ok(added, 'The wizard adds one SSH config host only after key selection.');
  report.alias = added[1];
  const identity = added[2].match(/IdentityFile\s+"(~\/\.ssh\/keys\/[A-Za-z0-9-]+\.key)"/);
  assert.ok(identity, 'Host config points to the private imported key.');
  report.identityFile = identity[1];
  const keyBytes = f.adb('exec-out', 'run-as', 'com.vstab', 'cat', 'files/home/' + identity[1].slice(2));
  assert.equal(crypto.createHash('sha256').update(keyBytes).digest('hex'), crypto.createHash('sha256').update(fs.readFileSync(fixtureKey)).digest('hex'));
  report.checks.keySelectedInRealAndroidPickerAndImportedWithoutChangingBytes = true;
  await capture('04-host-added');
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
  await capture('05-connected');
  await f.command(client, 'Remote-SSH: Close Remote Connection');
  await connectVisibleTarget(false);
  await f.command(client, 'Terminal: Create New Terminal');
  await client.waitFor('!!document.querySelector(".terminal-wrapper.active .xterm-screen")');
  await client.waitFor('document.querySelector(".terminal-wrapper.active")?.innerText.includes("@vstab-linux:")', 90000);
  const marker = 'vstab-wizard-linux-' + Date.now();
  report.linuxOutputFile = marker + '.txt';
  const command = `ssh-keygen -y -f ${identity[1]} > ~/.ssh/${marker}.pub && ssh -oBatchMode=yes -oStrictHostKeyChecking=yes ${report.alias} 'printf ${marker}' > ~/.ssh/${marker}.txt`;
  await f.terminal(client, command);
  await until(async () => { try { return read('files/home/.ssh/' + marker + '.txt') === marker; } catch { return false; } }, 60000);
  const linuxPublicKey = read('files/home/.ssh/' + marker + '.pub').trim().split(/\s+/).slice(0, 2).join(' ');
  assert.equal(linuxPublicKey, fixturePublicKey, 'Linux can open and parse the same selected private key.');
  report.checks.sameKeyReadableAndAuthenticatesFromLocalLinuxTerminal = true;
  await capture('06-linux-terminal-key');
  fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({passed: true, output, apkSha256: report.apkSha256, checks: report.checks}));
}

main().catch(async error => {
  report.error = error.stack || error.message;
  try { fs.mkdirSync(output, {recursive: true}); await capture('failure'); fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n'); } catch { }
  console.error(error.stack || error.message); process.exitCode = 1;
}).finally(() => client?.close());
