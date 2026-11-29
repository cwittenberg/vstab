#!/usr/bin/env node
'use strict';
// Use the installed Android workbench terminal; independently read Android files.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const f = require('./feature-proof.cjs');
const root = path.resolve(__dirname, '..');
let client;

async function main() {
  assert.ok(process.env.VSTAB_ANDROID_SERIAL && process.env.VSTAB_CDP_PORT,
    'Select the owned Android fixture and its WebView explicitly.');
  assert.match(process.env.VSTAB_CANDIDATE_SHA256 || '', /^[a-f0-9]{64}$/,
    'Provide the exact installed candidate SHA-256.');
  const output = path.resolve(process.env.VSTAB_PROOF_OUTPUT || path.join(root, 'artifacts/android-terminal-storage'));
  fs.mkdirSync(output, {recursive: true});
  const installed = f.adb('shell', 'pm', 'path', 'com.vstab').toString().trim().replace(/^package:/, '');
  const apkSha256 = f.adb('shell', 'sha256sum', installed).toString().split(/\s+/)[0];
  assert.equal(apkSha256, process.env.VSTAB_CANDIDATE_SHA256);
  const name = 'VStab-terminal-proof-' + Date.now();
  const androidPath = '/sdcard/Download/' + name;
  const contents = 'Android filesystem read through the Linux terminal: ' + name;
  const written = 'Linux terminal write visible in Android: ' + name;
  const report = {schema: 1, capturedAt: new Date().toISOString(), apkSha256,
    emulator: process.env.VSTAB_ANDROID_SERIAL, androidPath, checks: {},
    method: 'Real Android workbench terminal; independent adb Android filesystem readback.',
    limits: ['Android x86_64 emulator; physical ARM64 tablet is not established.']};
  try {
    f.adb('shell', 'mkdir', '-p', androidPath);
    // The fixture text is task-owned and contains only letters, spaces and the
    // generated alphanumeric basename. This is Android setup, not guest execution.
    f.adb('shell', 'sh', '-c', "'printf %s \"" + contents + "\" > " + androidPath + "/android.txt'");
    assert.equal(f.adb('shell', 'cat', androidPath + '/android.txt').toString(), contents);
    client = await f.CDP.connect();
    assert.equal(await client.evaluate('location.hostname'), 'localhost');
    assert.equal(await client.evaluate('document.visibilityState'), 'visible', 'Bring the actual Android workbench to the foreground first.');
    await f.command(client, 'Terminal: Create New Terminal');
    await client.waitFor('!!document.querySelector(".terminal-wrapper.active .xterm-screen")');
    await client.waitFor('document.querySelector(".terminal-wrapper.active")?.innerText.includes("@vstab-linux:")', 90000);
    await f.terminal(client, 'cd ' + androidPath + ' && cat /storage/emulated/0/Download/' + name
      + '/android.txt > /storage/self/primary/Download/' + name + "/linux-readback.txt && printf '%s' '"
      + written + "' > terminal.txt && printf '\\nAndroid files work through all three paths.\\n'");
    const deadline = Date.now() + 20000;
    let readback, terminal;
    while (Date.now() < deadline) {
      try {
        readback = f.adb('shell', 'cat', androidPath + '/linux-readback.txt').toString();
        terminal = f.adb('shell', 'cat', androidPath + '/terminal.txt').toString();
        if (readback === contents && terminal === written) break;
      } catch { /* Wait for terminal execution, never fabricate its output. */ }
      await f.delay(200);
    }
    assert.equal(readback, contents, 'Linux must read the actual Android-created bytes.');
    assert.equal(terminal, written, 'Linux terminal writes must be independently visible from Android.');
    report.checks = {realIntegratedTerminal: true, sdcardCwd: true, storageEmulatedRead: true,
      storageSelfWrite: true, androidIndependentReadback: true};
    await f.delay(500);
    const screenshot = path.join(output, 'android-files-in-linux-terminal.png');
    fs.writeFileSync(screenshot, f.adb('exec-out', 'screencap', '-p'));
    report.screenshot = path.relative(root, screenshot);
    fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({passed: true, output, checks: report.checks}));
  } catch (error) {
    report.error = error.message;
    fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n');
    throw error;
  } finally { client?.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
