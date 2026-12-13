#!/usr/bin/env node
'use strict';
// Observe real Android typing into the installed app; never inject PTY data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const f = require('./feature-proof.cjs');
const output = path.resolve(process.env.VSTAB_KEYBOARD_PROOF || 'artifacts/ssh-form/terminal-keyboard');
const candidate = path.resolve(process.env.VSTAB_CANDIDATE_APK || '.local/ssh-form/tested-debug.apk');
let client;
const report = {capturedAt: new Date().toISOString(), device: process.env.VSTAB_ANDROID_SERIAL,
  method: 'Actual Android KEYCODE_A..Z into the normal integrated terminal, observed trusted input events and terminal echo',
  physicalDeviceTested: false};
(async () => {
  assert.ok(process.env.VSTAB_ANDROID_SERIAL && process.env.VSTAB_CDP_PORT);
  fs.mkdirSync(output, {recursive: true});
  const installed = f.adb('shell', 'pm', 'path', 'com.vstab').toString().trim().split('\n')[0].replace(/^package:/, '');
  report.apkSha256 = f.adb('shell', 'sha256sum', installed).toString().split(/\s+/)[0];
  assert.equal(report.apkSha256, createHash('sha256').update(fs.readFileSync(candidate)).digest('hex'));
  client = await f.CDP.connect();
  if (!await client.evaluate('!!document.querySelector(".terminal-wrapper.active .xterm-screen")'))
    await f.command(client, 'Terminal: Create New Terminal');
  await client.waitFor('/^dev@vstab-linux:[^\\n]*\\$\\s*$/m.test(document.querySelector(".terminal-wrapper.active")?.innerText || "")', 90000);
  await client.click('.terminal-wrapper.active .xterm-screen');
  await client.waitFor('document.activeElement?.classList.contains("xterm-helper-textarea")');
  f.adb('shell', 'input', 'keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_C');
  await f.delay(250);
  await client.evaluate(`globalThis.__vstabTypingObservation=[];for(const type of ['keydown','input','keyup']) window.addEventListener(type,event=>{
    if(event.target?.classList.contains('xterm-helper-textarea')) __vstabTypingObservation.push({type:event.type,key:event.key,data:event.data,trusted:event.isTrusted,time:performance.now()});
  },true)`);
  report.expected = 'abcdefghijklmnopqrstuvwxyz'.repeat(3);
  for (const character of report.expected)
    f.adb('shell', 'input', 'keyevent', 'KEYCODE_' + character.toUpperCase());
  await f.delay(800);
  report.events = await client.evaluate('__vstabTypingObservation');
  report.receivedInput = report.events.filter(event => event.type === 'input').map(event => event.data || '').join('');
  const terminal = await client.evaluate('document.querySelector(".terminal-wrapper.active").innerText');
  const prompts = [...terminal.matchAll(/dev@vstab-linux:[^\n]*\$\s*/g)];
  assert.ok(prompts.length, 'The actual shell prompt remains visible.');
  const last = prompts.at(-1);
  report.terminalEcho = terminal.slice(last.index + last[0].length).replaceAll('\n', '').replaceAll('\r', '').trim();
  assert.equal(report.receivedInput, report.expected, 'Android delivers every character to the terminal input.');
  assert.equal(report.terminalEcho, report.expected, 'The real shell receives every character exactly once.');
  assert.ok(report.events.every(event => event.trusted), 'Observe genuine Android input.');
  fs.writeFileSync(path.join(output, 'typed-alphabet.png'), f.adb('exec-out', 'screencap', '-p'));
  report.passed = true;
})().catch(error => { report.error = error.stack; process.exitCode = 1; }).finally(() => {
  if (client) {
    try { f.adb('shell', 'input', 'keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_C'); } catch {}
    client.close();
  }
  fs.mkdirSync(output, {recursive:true});
  fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({passed: report.passed || false, output, error: report.error}));
});
