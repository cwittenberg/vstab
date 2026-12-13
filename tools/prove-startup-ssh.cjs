#!/usr/bin/env node
'use strict';

// Actual installed app: select an existing SSH config before Linux is ready,
// cancel/retry its encrypted-key prompt, then authenticate to the controlled
// demo server. Native taps/keys drive setup; CDP only observes the final editor.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const f = require('./feature-proof.cjs');
const root = path.resolve(__dirname, '..');
const output = path.resolve(process.env.VSTAB_STARTUP_SSH_PROOF || 'artifacts/startup-ssh');
const backup = path.resolve(process.env.VSTAB_STARTUP_SSH_BACKUP || '.local/startup-ssh-proof-backup-' + Date.now());
const fixture = path.join(root, '.local/demo/sidebar-keys');
const alias = 'vstab-startup-proof-' + Date.now();
const keyFile = 'files/home/.ssh/keys/' + alias;
const adbPath = process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, 'platform-tools/adb') : 'adb';
const originalFiles = new Map();
let seededKeyFile = keyFile;
const report = {schema: 1, capturedAt: new Date().toISOString(), checks: {}, screenshots: [],
  method: 'Cold app launch, UIAutomator native taps, actual Android Escape and credential input, ordinary remote workbench observation',
  physicalDeviceTested: false, sourceSha256: {}};
let client;
let secretEntered = false;

const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
function shellInput(script, privateInput = false) {
  try {
    return execFileSync(adbPath, ['-s', process.env.VSTAB_ANDROID_SERIAL, 'shell', 'sh'],
      {input: script, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe']});
  } catch (error) {
    if (privateInput) throw new Error('Private Android credential input failed.');
    throw error;
  }
}
function appWrite(filename, bytes) {
  execFileSync(adbPath, ['-s', process.env.VSTAB_ANDROID_SERIAL, 'shell', 'run-as', 'com.vstab',
    'sh', '-c', quote('umask 077; mkdir -p ' + quote(path.posix.dirname(filename)) + '; cat > ' + quote(filename))],
  {input: bytes, maxBuffer: 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe']});
}
function readOptional(filename) {
  try { return f.adb('exec-out', 'run-as', 'com.vstab', 'cat', filename); }
  catch { return null; }
}
function nativeNodes() {
  f.adb('shell', 'uiautomator', 'dump', '--compressed', '/sdcard/vstab-startup-ssh-ui.xml');
  const xml = f.adb('exec-out', 'cat', '/sdcard/vstab-startup-ssh-ui.xml').toString();
  const unescape = value => value.replace(/&(?:amp|quot|apos|lt|gt);|&#10;|&#13;/g,
    entity => ({'&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>', '&#10;': '\n', '&#13;': '\r'}[entity]));
  return [...xml.matchAll(/<node\b[^>]*>/g)].map(([node]) => Object.fromEntries(
    [...node.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, unescape(value)])));
}
function tap(node) {
  assert.ok(node, 'The requested normal Android control is visible.');
  const [left, top, right, bottom] = node.bounds.match(/\d+/g).map(Number);
  f.adb('shell', 'input', 'tap', String(Math.round((left + right) / 2)), String(Math.round((top + bottom) / 2)));
}
async function until(callback, timeout = 90000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await callback();
    if (value) return value;
    await f.delay(250);
  }
  throw new Error('Timed out during the startup SSH product journey.');
}
async function capture(name, settle = 500) {
  assert.equal(secretEntered, false, 'Never capture a screen containing a supplied credential.');
  if (settle) await f.delay(settle);
  fs.writeFileSync(path.join(output, name + '.png'), f.adb('exec-out', 'screencap', '-p'));
  report.screenshots.push(name + '.png');
}
function savedCredential(nodes = nativeNodes()) {
  return nodes.find(node => node['content-desc'] === 'SSH password or private key passphrase');
}
function restoreFiles() {
  for (const [filename, bytes] of originalFiles) {
    if (bytes === null) f.adb('shell', 'run-as', 'com.vstab', 'rm', '-f', filename);
    else appWrite(filename, bytes);
  }
  if (originalFiles.size) f.adb('shell', 'run-as', 'com.vstab', 'rm', '-f', seededKeyFile);
  report.appFilesRestored = originalFiles.size > 0;
}

async function main() {
  if (!process.argv.includes('--run')) {
    console.log('Prepared startup SSH proof. Use --run only after emulator handover.');
    return;
  }
  assert.ok(process.env.VSTAB_ANDROID_SERIAL && process.env.VSTAB_CDP_PORT, 'Select the task-owned emulator and CDP port.');
  assert.match(process.env.VSTAB_CANDIDATE_SHA256 || '', /^[a-f0-9]{64}$/, 'Provide the frozen candidate APK hash.');
  assert.equal(execFileSync('docker', ['inspect', '--format', '{{.Name}}', 'vstab-demo-ssh'], {encoding: 'utf8'}).trim(), '/vstab-demo-ssh');
  fs.mkdirSync(output, {recursive: true});
  fs.mkdirSync(backup, {recursive: true, mode: 0o700});
  const installed = f.adb('shell', 'pm', 'path', 'com.vstab').toString().trim().split('\n')[0].replace(/^package:/, '');
  report.apkSha256 = f.adb('shell', 'sha256sum', installed).toString().split(/\s+/)[0];
  assert.equal(report.apkSha256, process.env.VSTAB_CANDIDATE_SHA256, 'The tested APK is the exact frozen candidate.');
  if (process.env.VSTAB_CANDIDATE_APK)
    assert.equal(report.apkSha256, sha256(fs.readFileSync(process.env.VSTAB_CANDIDATE_APK)));
  report.emulator = process.env.VSTAB_ANDROID_SERIAL;
  report.alias = alias;
  for (const filename of ['android/app/src/main/java/app/vstab/MainActivity.java',
    'android/app/src/main/java/app/vstab/NativeSshKeys.java', 'tools/prove-startup-ssh.cjs'])
    report.sourceSha256[filename] = sha256(fs.readFileSync(path.join(root, filename)));

  f.adb('shell', 'am', 'force-stop', 'com.vstab');
  for (const filename of ['files/home/.ssh/config', 'shared_prefs/saved-ssh-hosts.xml', 'files/home/.ssh/known_hosts', 'shared_prefs/ssh-host-trust.xml']) {
    const bytes = readOptional(filename); originalFiles.set(filename, bytes);
    if (bytes !== null) fs.writeFileSync(path.join(backup, filename.replaceAll('/', '_')), bytes, {mode: 0o600});
  }
  fs.writeFileSync(path.join(backup, 'restore.json'), JSON.stringify({schema: 1, keyFile,
    files: [...originalFiles].map(([filename, bytes]) =>
      ({filename, existed: bytes !== null, sha256: bytes === null ? null : sha256(bytes)}))}, null, 2) + '\n', {mode: 0o600});
  appWrite(keyFile, fs.readFileSync(path.join(fixture, 'encrypted_ed25519')));
  const originalConfig = originalFiles.get('files/home/.ssh/config') || Buffer.alloc(0);
  appWrite('files/home/.ssh/config', Buffer.concat([Buffer.from('Host ' + alias
    + '\n  HostName 10.0.2.2\n  Port 22227\n  User developer\n  IdentityFile ~/.ssh/keys/' + alias
    + '\n  IdentitiesOnly yes\n  PreferredAuthentications publickey\n\n'), originalConfig]));
  report.originalConfigSha256 = sha256(originalConfig);
  f.adb('reverse', 'tcp:22227', 'tcp:22227');
  f.adb('shell', 'am', 'start', '-n', 'com.vstab/app.vstab.MainActivity');
  if (process.env.VSTAB_STARTUP_FAST_TAP) {
    assert.match(process.env.VSTAB_STARTUP_FAST_TAP, /^\d+,\d+$/, 'Use screenshot-verified Android startup button coordinates.');
    // Android displays its launch splash before MainActivity's startup controls.
    // This delay is bounded below the Linux boot time and the device capture
    // is reviewed before accepting the early-selection evidence.
    await f.delay(Number(process.env.VSTAB_STARTUP_FAST_TAP_DELAY_MS || 2000));
    await f.delay(250);
    await capture('01-saved-host-option-during-boot', 0);
    const [x, y] = process.env.VSTAB_STARTUP_FAST_TAP.split(',');
    f.adb('shell', 'input', 'tap', x, y);
    report.checks.savedHostChoiceTappedBeforeAccessibilityIdle = true;
    report.startupBootScreenshotRequiresVisualReview = true;
    report.startupTap = {x: Number(x), y: Number(y), basis: 'Explicit screenshot-verified native startup coordinates'};
  } else {
    const startup = await until(async () => {
      const nodes = nativeNodes();
      return nodes.some(node => node.text === 'Opening your workspace')
        && nodes.find(node => node.text === 'Connect to saved SSH host…');
    }, 45000);
    report.checks.savedHostChoiceVisibleBeforeLocalEditor = true;
    await capture('01-saved-host-option-during-boot');
    tap(startup);
  }
  const selected = await until(async () => nativeNodes().find(node => node.text.startsWith(alias)), 20000);
  await capture('02-saved-config-chooser');
  tap(selected);
  let credential = await until(async () => savedCredential(), 20000);
  assert.equal(credential.password, 'true', 'Encrypted-key passphrase is a native secret field.');
  const promptNodes = nativeNodes();
  assert.ok(promptNodes.some(node => /Key passphrase/.test(node.text)
    || node.text.includes('SSH key: ~/.ssh/keys/' + alias)), 'Encrypted saved key is selected alongside the secret field.');
  report.checks.encryptedSavedConfigRequestsPassphraseWithoutLocalEditor = true;
  await capture('03-encrypted-key-passphrase');
  f.adb('shell', 'input', 'keyevent', 'KEYCODE_ESCAPE');
  await until(async () => !savedCredential(), 15000);
  report.checks.escapeCancelsNativePassphrase = true;
  tap(await until(async () => nativeNodes().find(node => node.text === 'Connect' && node['resource-id'] === 'com.vstab:id/connect')));
  credential = await until(async () => savedCredential(), 15000);
  assert.equal(credential.password, 'true');
  report.checks.cancelledAuthenticationCanRetrySavedConfig = true;
  await capture('04-retry-passphrase');
  tap(credential);
  f.adb('shell', 'input', 'keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_A');
  const passphrase = fs.readFileSync(path.join(fixture, 'encrypted.passphrase'), 'utf8').trim();
  if (!/^[A-Za-z0-9_-]+$/.test(passphrase)) throw new Error('The controlled passphrase fixture must use URL-safe characters.');
  secretEntered = true;
  shellInput('input text ' + quote(passphrase) + '\n', true);
  const submit = nativeNodes().find(node => node['resource-id'] === 'android:id/button1' && node.text.toLowerCase() === 'connect');
  tap(submit);
  await until(async () => !savedCredential(), 15000);
  secretEntered = false;

  const fingerprint = execFileSync('ssh-keygen', ['-lf', path.join(root, '.local/demo/known_hosts')], {encoding: 'utf8'})
    .match(/SHA256:[A-Za-z0-9+/]+/)[0];
  const pid = f.adb('shell', 'pidof', 'com.vstab').toString().trim().split(/\s/)[0];
  f.adb('forward', 'tcp:' + process.env.VSTAB_CDP_PORT, 'localabstract:webview_devtools_remote_' + pid);
  const remote = await until(async () => {
    const nodes = nativeNodes();
    if (nodes.some(node => node.text === 'Verify SSH host')) {
      assert.ok(nodes.some(node => node.text.includes(fingerprint)), 'Verify the demo host against its independent fingerprint.');
      tap(nodes.find(node => node.text.toLowerCase() === 'trust and connect'));
      report.checks.nativeHostFingerprintVerified = true;
    }
    try {
      const targets = await (await fetch('http://127.0.0.1:' + process.env.VSTAB_CDP_PORT + '/json/list')).json();
      return targets.find(target => {
        try { const state = JSON.parse(target.description); return state.visible && state.attached && /^http:\/\/127\.0\.0\.[1-4]:/.test(target.url); }
        catch { return false; }
      });
    } catch { return false; }
  }, 180000);
  client = await f.CDP.connect(remote.id);
  await client.waitFor('!!document.querySelector(".part.statusbar")', 90000);
  // The workbench displays the selected config alias (long aliases are
  // truncated), while the native connection uses its resolved HostName.
  await client.waitFor('document.getElementById("status.host")?.textContent.includes("SSH: vstab-startup-proof-")', 90000);
  report.remoteUrl = await client.evaluate('location.href');
  report.checks.encryptedKeyAuthenticatesActualRemoteWorkbench = true;
  await f.delay(3000);
  assert.equal(await client.evaluate('location.href'), report.remoteUrl, 'Background Linux readiness must not replace the selected remote workspace.');
  report.checks.remoteWorkspaceRetainsForeground = true;
  await capture('05-saved-encrypted-key-connected');
}

if (process.argv.includes('--restore')) {
  assert.ok(process.env.VSTAB_STARTUP_SSH_BACKUP && process.env.VSTAB_ANDROID_SERIAL);
  const receipt = JSON.parse(fs.readFileSync(path.join(backup, 'restore.json'), 'utf8'));
  seededKeyFile = receipt.keyFile;
  assert.match(seededKeyFile, /^files\/home\/\.ssh\/keys\/vstab-startup-proof-\d+$/);
  for (const item of receipt.files) {
    assert.ok(['files/home/.ssh/config', 'shared_prefs/saved-ssh-hosts.xml', 'files/home/.ssh/known_hosts', 'shared_prefs/ssh-host-trust.xml'].includes(item.filename));
    const bytes = item.existed ? fs.readFileSync(path.join(backup, item.filename.replaceAll('/', '_'))) : null;
    if (bytes !== null) assert.equal(sha256(bytes), item.sha256);
    originalFiles.set(item.filename, bytes);
  }
  f.adb('shell', 'am', 'force-stop', 'com.vstab');
  restoreFiles();
  console.log(JSON.stringify({restored: true, backup, emulator: process.env.VSTAB_ANDROID_SERIAL}));
} else if (process.argv.includes('--run')) {
  main().then(() => { report.passed = true; }).catch(error => {
    report.error = error.stack; process.exitCode = 1;
  }).finally(async () => {
    if (!secretEntered) { try { if (!report.passed) await capture('failure'); } catch {} }
    client?.close();
    try {
      if (originalFiles.size && process.env.VSTAB_KEEP_SSH_PROOF_SESSION === '1' && report.passed) {
        report.appFileRestoreDeferred = true;
        report.restoreCommand = 'VSTAB_STARTUP_SSH_BACKUP=' + quote(backup) + ' node tools/prove-startup-ssh.cjs --restore';
      } else {
        if (originalFiles.size) f.adb('shell', 'am', 'force-stop', 'com.vstab');
        restoreFiles();
      }
    } catch { report.restoreError = 'Automatic app-file restore failed; preserved backups require restoration.'; process.exitCode = 1; }
    fs.mkdirSync(output, {recursive: true});
    fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({passed: !!report.passed && !report.restoreError, output, backup, error: report.error || report.restoreError}));
  });
} else main();
