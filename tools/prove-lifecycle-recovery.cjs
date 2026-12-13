#!/usr/bin/env node
'use strict';

// Real installed Android app only. Lifecycle input and typing use ordinary
// Android/VS Code UI; CDP reads the rendered editor and terminal for evidence.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const f = require('./feature-proof.cjs');
const root = path.resolve(__dirname, '..');
const option = name => process.argv.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3);
const output = path.resolve(process.env.VSTAB_LIFECYCLE_PROOF || 'artifacts/lifecycle-recovery');
const dwellMs = Number(option('dwell-ms') || process.env.VSTAB_LIFECYCLE_DWELL_MS || '70000');
const requestedMode = option('mode');
const selectedScenarios = option('scenarios');
const scenarios = (selectedScenarios === undefined ? 'home,screen-off' : selectedScenarios).split(',').filter(Boolean);
if (process.argv.includes('--transport-loss')) scenarios.push('ssh-transport-loss');
const runId = Date.now().toString();
const unsavedText = 'VSTAB_UNSAVED_LIFECYCLE_' + runId;
const report = {schema: 1, capturedAt: new Date().toISOString(), runId, checks: {}, observations: {}, screenshots: [],
  method: 'Actual installed Android APK; Home/app switch, Android screen-off/wake, ordinary VS Code editor input and integrated-terminal shell commands',
  physicalDeviceTested: false, limits: ['Android x86_64 emulator; physical tablet power-management behavior is not established.']};
let client, initialTargetId, initialOrigin, initialUrl, mode, androidTaskId, initialAndroidActivities, initialAndroidActivity, fixturePaused = false, idleForced = false;

function capture(name) {
  const filename = name + '.png';
  fs.writeFileSync(path.join(output, filename), f.adb('exec-out', 'screencap', '-p'));
  report.screenshots.push(filename);
}
function pass(name, details) {
  report.checks[name] = true;
  if (details) report.observations[name] = details;
  fs.writeFileSync(path.join(output, 'progress.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('PASS: ' + name);
}
function restoreIdle() {
  if (!idleForced) return;
  f.adb('shell', 'dumpsys', 'deviceidle', 'unforce');
  f.adb('shell', 'dumpsys', 'battery', 'reset');
  idleForced = false;
  const battery = f.adb('shell', 'dumpsys', 'battery').toString();
  report.observations.dozeRestoredBatteryState = battery;
  for (const before of report.observations.dozePreviousBatteryState?.match(/(?:AC|USB|Wireless|Dock) powered: (?:true|false)/g) || [])
    assert.ok(battery.includes(before), 'Restore the original emulator power source: ' + before);
}
function androidActivities() {
  const dump = f.adb('shell', 'dumpsys', 'activity', 'activities').toString();
  const activities = [...dump.matchAll(/Hist\s+#\d+: ActivityRecord\{([^ ]+) u\d+ com\.vstab\/app\.vstab\.[^ ]+ t(\d+)/g)]
    .map(match => ({id: match[1], taskId: Number(match[2])}));
  const resumed = dump.match(/topResumedActivity=ActivityRecord\{([^ ]+) u\d+ com\.vstab\/app\.vstab\.[^ ]+ t(\d+)/);
  return {activities, resumed: resumed ? {id: resumed[1], taskId: Number(resumed[2])} : null};
}
function foreground() {
  assert.ok(Number.isInteger(androidTaskId), 'An existing Android task must be selected before foregrounding.');
  f.adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
  f.adb('shell', 'wm', 'dismiss-keyguard');
  // Focus the existing task directly. A launcher start can create another
  // MainActivity or deliver a new navigation Intent to the current workspace.
  const result = f.adb('shell', 'am', 'task', 'focus', String(androidTaskId)).toString();
  assert.ok(result.includes('Setting focus to task ' + androidTaskId), 'Android focuses the selected existing task.');
}

async function dwell(scenario) {
  const deadline = Date.now() + dwellMs;
  console.log('WAIT: ' + scenario + ' for ' + dwellMs + ' ms');
  while (Date.now() < deadline) {
    await f.delay(Math.min(30000, deadline - Date.now()));
    if (Date.now() < deadline) console.log('WAIT: ' + scenario + ', ' + Math.ceil((deadline - Date.now()) / 1000) + ' seconds remain');
  }
}
const terminalText = `(document.querySelector('.terminal-wrapper.active')?.innerText || '').replaceAll(String.fromCharCode(160), ' ')`;
async function shellProof(stage, initialize = false) {
  const suffix = runId + '_' + stage.toUpperCase().replaceAll('-', '_');
  const expected = 'VSTAB_LIFECYCLE_' + suffix;
  // The completed token is absent from the typed command. A terminal echo
  // therefore cannot satisfy the output assertion if the backend is dead.
  const command = (initialize ? 'VSTAB_LIFECYCLE_RUN=' + runId + '; ' : '')
    + 'test "$VSTAB_LIFECYCLE_RUN" = ' + runId
    + " && printf '\\n%s%s\\n' 'VSTAB_LIFECYCLE_' '" + suffix + "'";
  await f.terminal(client, command);
  await client.waitFor(`(${terminalText}).split(String.fromCharCode(10)).some(row => row.trim() === ${JSON.stringify(expected)})`, 60000);
  pass(stage + '-real-shell-command-completed');
}
async function assertUnsaved(stage) {
  await client.waitFor(`[...document.querySelectorAll('.editor-instance .monaco-editor .view-lines')]
    .some(e=>e.textContent.replaceAll(String.fromCharCode(160),' ').includes(${JSON.stringify(unsavedText)}))
    && !!document.querySelector('.tab.dirty')`, 30000);
  const state = await client.evaluate(`({
    text: [...document.querySelectorAll('.editor-instance .monaco-editor .view-lines')].map(e=>e.textContent.replaceAll(String.fromCharCode(160),' ')).join(String.fromCharCode(10)),
    dirty: !!document.querySelector('.tab.dirty')
  })`);
  assert.ok(state.text.includes(unsavedText), stage + ': the text entered into the unsaved editor survives.');
  assert.equal(state.dirty, true, stage + ': the editor remains unsaved.');
  pass(stage + '-unsaved-editor-preserved');
}
async function assertSurface(stage) {
  const targets = await (await fetch('http://127.0.0.1:' + process.env.VSTAB_CDP_PORT + '/json/list')).json();
  const visible = targets.filter(t => {
    try { const state = JSON.parse(t.description); return t.type === 'page' && state.visible && state.attached; }
    catch { return false; }
  });
  assert.ok(visible.some(t => t.id === initialTargetId), stage + ': the same Android WebView is active.');
  assert.equal(await client.evaluate('location.origin'), initialOrigin, stage + ': editor origin is unchanged.');
  assert.equal(await client.evaluate('location.href'), initialUrl, stage + ': workspace URL is unchanged.');
  assert.equal(await client.evaluate('document.visibilityState'), 'visible');
  const android = androidActivities();
  assert.deepEqual(android.activities, initialAndroidActivities, stage + ': no Android activities were added or replaced.');
  assert.deepEqual(android.resumed, initialAndroidActivity, stage + ': the same Android activity is resumed.');
  pass(stage + '-same-workspace-webview-and-origin', {androidTaskId, androidActivityId: android.resumed.id, androidActivityCount: android.activities.length, targetId: initialTargetId});
}
function pauseFixture() {
  assert.equal(mode, 'ssh', 'The transport-loss scenario needs an SSH workspace.');
  assert.equal(process.env.VSTAB_LIFECYCLE_SSH_FIXTURE, 'vstab-demo-ssh',
    'Explicitly select the isolated vstab-demo-ssh fixture before pausing it.');
  assert.equal(execFileSync('docker', ['inspect', '--format', '{{.Name}}', 'vstab-demo-ssh'], {encoding: 'utf8'}).trim(), '/vstab-demo-ssh');
  execFileSync('docker', ['pause', 'vstab-demo-ssh'], {stdio: 'pipe'});
  fixturePaused = true;
}
function unpauseFixture() {
  if (!fixturePaused) return;
  execFileSync('docker', ['unpause', 'vstab-demo-ssh'], {stdio: 'pipe'});
  fixturePaused = false;
}
async function scenario(name) {
  console.log('START: ' + name);
  if (name === 'home' || name === 'ssh-transport-loss') {
    f.adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
    if (name === 'ssh-transport-loss') pauseFixture();
  } else if (name === 'settings') {
    f.adb('shell', 'am', 'start', '-a', 'android.settings.SETTINGS');
  } else if (name === 'screen-off' || name === 'doze') {
    f.adb('shell', 'input', 'keyevent', 'KEYCODE_SLEEP');
    const power = f.adb('shell', 'dumpsys', 'power').toString();
    assert.match(power, /mWakefulness=(?:Asleep|Dozing)/, 'Android reports that its screen has gone to sleep.');
    pass('android-screen-off-observed');
    if (name === 'doze') {
      const battery = f.adb('shell', 'dumpsys', 'battery').toString();
      assert.doesNotMatch(battery, /UPDATES STOPPED/, 'Doze proof requires the task emulator normal battery simulation.');
      report.observations.dozePreviousBatteryState = battery;
      idleForced = true;
      f.adb('shell', 'dumpsys', 'battery', 'unplug');
      f.adb('shell', 'dumpsys', 'deviceidle', 'force-idle');
      const idle = f.adb('shell', 'dumpsys', 'deviceidle').toString();
      assert.match(idle, /mState=IDLE\b/, 'Android confirms forced device idle.');
      report.observations.dozeIdleState = idle.split('\n').filter(line => /mState=|mLightState=|mForceIdle=|mScreenOn=|mCharging=/.test(line)).map(line => line.trim());
      pass('android-forced-doze-observed');
    }
  } else throw new Error('Unsupported scenario: ' + name);
  const started = Date.now();
  try { await dwell(name); }
  finally { unpauseFixture(); restoreIdle(); foreground(); }
  report.observations[name + '-background-duration-ms'] = Date.now() - started;
  await f.delay(1500);
  await assertSurface(name);
  await assertUnsaved(name);
  await shellProof(name);
  capture(name + '-recovered');
}
async function trustFixture() {
  const trustLabel = await client.evaluate(`(() => {
    const modal = document.querySelector('.monaco-dialog-box');
    return modal?.offsetHeight && /trust/i.test(modal.innerText)
      ? [...modal.querySelectorAll('.monaco-button')].map(e=>e.textContent.trim()).find(label=>/Yes, I trust/.test(label)) : null;
  })()`);
  const restricted = await client.evaluate(`document.body.innerText.includes('Restricted Mode')`);
  if (!trustLabel && !restricted) return;
  assert.ok(process.argv.includes('--trust-fixture'),
    'Trust the controlled test workspace before the proof, or explicitly pass --trust-fixture.');
  if (trustLabel) await client.clickText(trustLabel, '.monaco-dialog-box .monaco-button');
  else {
    await client.click('[aria-label="Restricted Mode: Some features are disabled because this folder is not trusted."]');
    await client.waitFor(`[...document.querySelectorAll('a.monaco-button')].some(e=>e.textContent.trim()==='Trust')`);
    await client.clickText('Trust');
    await client.key('Escape', 'Escape', 27);
  }
  await client.waitFor(`!document.body.innerText.includes('Restricted Mode')`, 60000);
  pass('controlled-fixture-trusted-through-ui');
}
async function nativeReconnect() {
  assert.equal(mode, 'ssh', 'Native reconnect requires the active SSH workspace.');
  const alias = option('ssh-alias') || process.env.VSTAB_LIFECYCLE_SSH_ALIAS || 'lifecycle-test';
  console.log('START: native-ssh-reconnect');
  // Observe only rendered status-bar changes. No extension or connection model
  // is read or changed; even a very short reconnect remains in the DOM trace.
  await client.evaluate(`(() => {
    const observation = {trace: [], observer: null};
    const sample = () => {
      const status = document.getElementById('vstab.ssh.connection') || document.querySelector('[id$=".vstab.ssh.connection"]');
      const state = {text: status?.textContent || '', icons: [...status?.querySelectorAll('.codicon') || []].map(e=>e.className)};
      if (JSON.stringify(observation.trace.at(-1)) !== JSON.stringify(state)) observation.trace.push(state);
    };
    observation.observer = new MutationObserver(sample);
    observation.observer.observe(document.querySelector('.part.statusbar'), {childList:true, subtree:true, attributes:true, characterData:true});
    globalThis.__vstabLifecycleReconnectObservation = observation; sample();
  })()`);
  try {
    await f.command(client, 'Remote-SSH: Reconnect to Host');
    await client.waitFor(`[...document.querySelectorAll('.quick-input-widget .label-name')].some(e=>e.textContent.trim()===${JSON.stringify(alias)})`, 30000);
    await client.clickText(alias, '.quick-input-widget .label-name');
    await client.waitFor(`globalThis.__vstabLifecycleReconnectObservation.trace.some(state=>state.icons.some(icon=>icon.includes('codicon-sync')))`, 30000);
    pass('native-ssh-reconnect-entered-restoring-state');
    await client.waitFor(`(() => {
      const status = document.getElementById('vstab.ssh.connection') || document.querySelector('[id$=".vstab.ssh.connection"]');
      return !!status?.querySelector('.codicon-circle-filled');
    })()`, 120000);
    await assertSurface('native-ssh-reconnect');
    await assertUnsaved('native-ssh-reconnect');
    await shellProof('native-ssh-reconnect');
    capture('native-ssh-reconnect-recovered');
  } finally {
    report.observations.nativeReconnectStatusTrace = await client.evaluate(`(() => {
      const observation = globalThis.__vstabLifecycleReconnectObservation;
      observation?.observer.disconnect(); delete globalThis.__vstabLifecycleReconnectObservation;
      return observation?.trace || [];
    })()`);
  }
}
async function reloadWindow() {
  console.log('START: developer-reload-window');
  const reloadingClient = client;
  await reloadingClient.send('Page.enable');
  const frame = (await reloadingClient.send('Page.getFrameTree')).frameTree.frame.id;
  let acceptReloadNavigation = true, navigationTimeout;
  const handledDialogs = [];
  report.observations.reloadNavigationDialogs = [];
  reloadingClient.on('Page.javascriptDialogOpening', dialog => {
    // This permission applies only to the explicit Reload Window operation on
    // the proof-owned dirty tab. Ordinary dialogs keep their normal behavior.
    if (!acceptReloadNavigation || dialog.type !== 'beforeunload') return;
    handledDialogs.push(reloadingClient.send('Page.handleJavaScriptDialog', {accept: true}).then(() => {
      report.observations.reloadNavigationDialogs.push({type: dialog.type, accepted: true});
    }));
    // Keep an asynchronous protocol error observed until the awaited reload
    // operation can report it, instead of creating an unhandled rejection.
    handledDialogs.at(-1).catch(() => {});
  });
  const navigated = new Promise((resolve, reject) => {
    navigationTimeout = setTimeout(() => reject(new Error('Reload Window did not navigate its main frame.')), 90000);
    reloadingClient.on('Page.frameNavigated', event => {
      if (event.frame.id === frame && !event.frame.parentId) resolve();
    });
  });
  navigated.catch(() => {});
  try {
    await f.command(reloadingClient, 'Developer: Reload Window');
    await navigated;
    await Promise.all(handledDialogs);
    pass('developer-reload-window-main-frame-reloaded');
  } finally {
    acceptReloadNavigation = false;
    clearTimeout(navigationTimeout);
  }
  client.close();
  client = await f.CDP.connect(initialTargetId);
  await client.waitFor('!!document.querySelector(".part.statusbar")', 120000);
  await assertSurface('developer-reload-window');
  await client.waitFor(`[...document.querySelectorAll('.editor-instance .monaco-editor .view-lines')].some(e=>e.textContent.replaceAll(String.fromCharCode(160),' ').includes(${JSON.stringify(unsavedText)}))`, 90000);
  await assertUnsaved('developer-reload-window');
  // An ordinary terminal may be replaced during stock VS Code reload. Prove a
  // fresh command after reload; lifecycle scenarios above require the old shell.
  await f.command(client, 'Terminal: Create New Terminal');
  await client.waitFor('!!document.querySelector(".terminal-wrapper.active .xterm-screen")', 60000);
  await client.waitFor(`/[#$>][ ]*$/m.test(${terminalText})`, 90000);
  await shellProof('developer-reload-window', true);
  capture('developer-reload-window-recovered');
}
async function main() {
  if (!process.argv.includes('--run')) {
    console.log('Prepared real Android lifecycle proof. Set VSTAB_ANDROID_SERIAL, VSTAB_CDP_PORT and VSTAB_CANDIDATE_SHA256, then --run.');
    console.log('Options: --mode=local|ssh --scenarios=home,settings,screen-off,doze --dwell-ms=70000 --reload --trust-fixture --native-reconnect --ssh-alias=lifecycle-test');
    console.log('--transport-loss also pauses the explicitly selected VSTAB_LIFECYCLE_SSH_FIXTURE=vstab-demo-ssh for the dwell.');
    return;
  }
  assert.match(process.env.VSTAB_ANDROID_SERIAL || '', /^emulator-\d+$/, 'Choose the explicitly owned emulator.');
  assert.match(process.env.VSTAB_CDP_PORT || '', /^\d+$/, 'Choose its explicit CDP forward port.');
  assert.match(process.env.VSTAB_CANDIDATE_SHA256 || '', /^[a-f0-9]{64}$/, 'Provide the exact frozen candidate hash.');
  assert.ok(Number.isInteger(dwellMs) && dwellMs >= 1000 && dwellMs <= 600000, 'Dwell must be between 1 second and 10 minutes.');
  assert.ok(!requestedMode || ['local', 'ssh'].includes(requestedMode), 'Select local or SSH mode.');
  fs.mkdirSync(output, {recursive: true});
  let failure;
  try {
    const installed = f.adb('shell', 'pm', 'path', 'com.vstab').toString().trim().split('\n')[0].replace(/^package:/, '');
    report.apkSha256 = f.adb('shell', 'sha256sum', installed).toString().split(/\s+/)[0];
    assert.equal(report.apkSha256, process.env.VSTAB_CANDIDATE_SHA256, 'The installed APK is the candidate being tested.');
    if (process.env.VSTAB_CANDIDATE_APK)
      assert.equal(createHash('sha256').update(fs.readFileSync(process.env.VSTAB_CANDIDATE_APK)).digest('hex'), report.apkSha256);
    report.emulator = process.env.VSTAB_ANDROID_SERIAL;
    report.scriptSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
    report.dwellMs = dwellMs;
    report.scenarios = scenarios;
    const pid = f.adb('shell', 'pidof', 'com.vstab').toString().trim();
    assert.match(pid, /^\d+$/, 'One app process is running.');
    report.appPid = pid;
    f.adb('forward', 'tcp:' + process.env.VSTAB_CDP_PORT, 'localabstract:webview_devtools_remote_' + pid);
    client = await f.CDP.connect();
    await client.waitFor('!!document.querySelector(".part.statusbar")', 180000);
    const android = androidActivities();
    assert.ok(android.resumed, 'Begin in an already resumed VStab workspace activity.');
    androidTaskId = android.resumed.taskId;
    initialAndroidActivity = android.resumed;
    initialAndroidActivities = android.activities;
    report.initialAndroidTaskId = androidTaskId;
    report.initialAndroidActivity = initialAndroidActivity;
    report.initialAndroidActivities = initialAndroidActivities;
    initialTargetId = client.target.id;
    initialOrigin = await client.evaluate('location.origin');
    initialUrl = await client.evaluate('location.href');
    mode = new URL(initialOrigin).hostname === 'localhost' ? 'local' : 'ssh';
    if (requestedMode) assert.equal(mode, requestedMode, 'Begin in the requested workspace mode.');
    report.mode = mode;
    report.initialTargetId = initialTargetId;
    report.initialOrigin = initialOrigin;
    report.initialUrl = initialUrl;
    await trustFixture();
    await f.command(client, 'Terminal: Create New Terminal');
    await client.waitFor('!!document.querySelector(".terminal-wrapper.active .xterm-screen")', 90000);
    await client.waitFor(`/[#$>][ ]*$/m.test(${terminalText})`, 90000);
    await shellProof('initial', true);
    await f.command(client, 'File: New Untitled Text File');
    await client.waitFor('!!document.querySelector(".editor-instance .monaco-editor .view-lines")');
    await client.click('.editor-instance .monaco-editor .view-lines');
    await f.typeKeys(client, unsavedText);
    await assertUnsaved('initial');
    capture('initial-workspace');
    for (const name of scenarios) await scenario(name);
    if (process.argv.includes('--native-reconnect')) await nativeReconnect();
    if (process.argv.includes('--reload')) await reloadWindow();
  } catch (error) {
    failure = error;
    report.error = error.message;
    try { capture('failure'); } catch {}
    try { report.failureVisibleText = (await client?.evaluate('document.body.innerText'))?.slice(-14000); } catch {}
  } finally {
    try { unpauseFixture(); } catch (error) { report.fixtureCleanupError = error.message; }
    try { restoreIdle(); if (androidTaskId !== undefined) foreground(); } catch {}
    client?.close();
    report.result = failure ? 'failed' : 'passed';
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n');
    console.log('Lifecycle proof: ' + report.result + ' — ' + path.join(output, 'proof.json'));
  }
  if (failure) throw failure;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
