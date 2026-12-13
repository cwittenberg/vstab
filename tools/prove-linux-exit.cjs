#!/usr/bin/env node
'use strict';

// Actual installed debug APK: Home preserves the guest; Android Back closes
// the last window and stops it. Run last, after SSH/input proof, on an explicitly owned emulator.
// --swipe additionally restarts the app and removes its card in Android Recents.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const f = require('./feature-proof.cjs');

const root = path.resolve(__dirname, '..');
const output = path.resolve(process.env.VSTAB_LINUX_EXIT_PROOF || 'artifacts/ssh-form/linux-exit');
const candidate = path.resolve(process.env.VSTAB_CANDIDATE_APK || 'android/app/build/outputs/apk/debug/app-debug.apk');
const report = {schema: 1, capturedAt: new Date().toISOString(), device: process.env.VSTAB_ANDROID_SERIAL,
  input: 'Android Home, Android Back closes the last window; optional Android Recents card swipe',
  checks: {}, screenshots: [], limits: ['Android emulator; physical tablet lifecycle is not qualified.',
    'This proof requires one built-in Linux workspace and no unsaved changes.']};
let client, appUid;

async function until(callback, message, timeout = 45000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await callback();
    if (value) return value;
    await f.delay(250);
  }
  throw new Error(message);
}

function capture(name) {
  fs.writeFileSync(path.join(output, name + '.png'), f.adb('exec-out', 'screencap', '-p'));
  report.screenshots.push(name + '.png');
}

function windowFocus() {
  return f.adb('shell', 'dumpsys', 'window').toString().match(/mCurrentFocus=.*$/m)?.[0] || '';
}

function appActivities() {
  const dump = f.adb('shell', 'dumpsys', 'activity', 'activities').toString();
  return [...new Set([...dump.matchAll(/ActivityRecord\{([a-f0-9]+)\s+u\d+\s+com\.vstab\/app\.vstab\.(?:MainActivity|WorkspaceActivity|DocumentActivity)\b/g)]
    .map(match => match[1]))];
}

function guests() {
  const rows = f.adb('shell', 'ps', '-A', '-o', 'PID,PPID,UID,NAME').toString().trim().split('\n').slice(1);
  return rows.map(line => {
    const [pid, parentPid, uid, ...name] = line.trim().split(/\s+/);
    return {pid, parentPid, uid, name: name.join(' ')};
  }).filter(row => row.uid === appUid && /qemu/i.test(row.name));
}

function guestIdentity(row) {
  const stat = f.adb('exec-out', 'run-as', 'com.vstab', 'cat', '/proc/' + row.pid + '/stat').toString();
  const startTicks = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[19];
  assert.match(startTicks || '', /^\d+$/, 'The real guest process must expose its start time.');
  return {...row, startTicks};
}

function assertSameGuest(expected, stage) {
  const current = guests();
  assert.equal(current.length, 1, stage + ': exactly one app-owned QEMU process remains.');
  assert.deepEqual(guestIdentity(current[0]), expected, stage + ': Home must preserve the same Linux process.');
}

function androidUi(stage) {
  const remote = '/sdcard/vstab-linux-exit-ui.xml';
  f.adb('shell', 'uiautomator', 'dump', '--compressed', remote);
  const xml = f.adb('exec-out', 'cat', remote).toString();
  fs.writeFileSync(path.join(output, stage + '-android-ui.xml'), xml);
  assert.doesNotMatch(xml, /text="(?:Stop Linux|Keep running|Local workspace)"/,
    stage + ': no Linux shutdown-choice dialog may appear.');
  return xml;
}

function foregroundApp() {
  f.adb('shell', 'am', 'start', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER',
    '--activity-single-top', '-f', '0x10200000', '-n', 'com.vstab/app.vstab.MainActivity');
}

async function connectLocal() {
  client?.close();
  const pid = f.adb('shell', 'pidof', 'com.vstab').toString().trim();
  assert.match(pid, /^\d+$/, 'One app process must be running.');
  f.adb('forward', 'tcp:' + process.env.VSTAB_CDP_PORT, 'localabstract:webview_devtools_remote_' + pid);
  client = await f.CDP.connect();
  await client.waitFor('!!document.querySelector(".part.statusbar")', 300000);
  assert.equal(await client.evaluate('location.hostname'), 'localhost', 'Begin in the built-in local Linux workspace.');
  assert.equal(appActivities().length, 1, 'Exit proof requires the last app window.');
}

async function closeThroughAndroidBack() {
  for (let i = 0; i < 2; i++) await client.key('Escape', 'Escape', 27);
  assert.equal(await client.evaluate('!!document.querySelector(".tab.dirty")'), false,
    'Save or close existing dirty tabs before the lifecycle proof.');
  capture('03-before-closing-window');
  // The first Back may dismiss Android's keyboard; the next closes the app.
  for (let attempt = 0; attempt < 3 && /com\.vstab\//.test(windowFocus()); attempt++) {
    f.adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    await f.delay(500);
  }
  await until(() => !/com\.vstab\//.test(windowFocus()), 'Android Back did not close the last window.', 15000);
  client.close(); client = null;
  await until(() => guests().length === 0, 'Linux remained running after its last workspace closed.');
  androidUi('closed-window'); capture('04-window-and-linux-closed');
  report.checks.androidBackClosesTheAppAndStopsLinuxWithoutShutdownPrompt = true;
  report.guestProcessesAfterClose = guests();
}

function bounds(node) {
  const value = node.bounds?.match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/);
  return value ? value.slice(1).map(Number) : null;
}

async function swipeLastTask() {
  foregroundApp();
  await until(() => /com\.vstab\//.test(windowFocus()), 'The app did not reopen.', 15000);
  await connectLocal();
  const current = guests(); assert.equal(current.length, 1, 'Reopened app starts one built-in Linux process.');
  report.reopenedGuest = guestIdentity(current[0]);
  f.adb('shell', 'input', 'keyevent', 'KEYCODE_APP_SWITCH'); await f.delay(1000);
  const xml = androidUi('recents-before-swipe');
  const size = f.adb('shell', 'wm', 'size').toString();
  const match = size.match(/Override size: (\d+)x(\d+)/) || size.match(/Physical size: (\d+)x(\d+)/);
  assert.ok(match, 'Android reports its screen size.');
  const [width, height] = match.slice(1).map(Number);
  const cards = [...xml.matchAll(/<node\b[^>]*>/g)].map(([node]) => Object.fromEntries(
    [...node.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value])))
    .filter(node => /\bvstab\b/i.test(node['content-desc'] || ''))
    .map(node => ({description: node['content-desc'], bounds: bounds(node)}))
    .filter(node => node.bounds && node.bounds[2] - node.bounds[0] > width / 4
      && node.bounds[3] - node.bounds[1] > height / 4);
  assert.equal(cards.length, 1, 'Identify exactly one large VStab Recents card before swiping.');
  const card = cards[0]; report.recentsCard = card; capture('05-recents-before-swipe');
  const [left, top, right, bottom] = card.bounds;
  f.adb('shell', 'input', 'swipe', String(Math.round((left + right) / 2)), String(Math.round((top + bottom) / 2)),
    String(Math.round((left + right) / 2)), String(Math.round(height * 0.04)), '350');
  await until(() => appActivities().length === 0, 'The VStab task was not removed from Recents.', 15000);
  await until(() => guests().length === 0, 'Linux remained running after the last app task was swiped away.');
  client.close(); client = null;
  androidUi('swiped-last-task'); capture('06-task-and-linux-closed');
  report.checks.swipingLastAppTaskStopsLinux = true;
}

async function main() {
  if (!process.argv.includes('--run')) {
    console.log('Prepared Linux exit proof. Use --run on the owned emulator after SSH/Escape proof; add --swipe for Recents.');
    return;
  }
  assert.ok(process.env.VSTAB_ANDROID_SERIAL && process.env.VSTAB_CDP_PORT, 'Select the owned emulator and CDP port.');
  fs.mkdirSync(output, {recursive: true});
  let failure;
  try {
    report.apkSha256 = createHash('sha256').update(fs.readFileSync(candidate)).digest('hex');
    if (process.env.VSTAB_CANDIDATE_SHA256) assert.equal(report.apkSha256, process.env.VSTAB_CANDIDATE_SHA256);
    const installed = f.adb('shell', 'pm', 'path', 'com.vstab').toString().trim().split('\n')[0].replace(/^package:/, '');
    assert.match(installed, /^\/data\/app\/[A-Za-z0-9_./=+~\-]+\.apk$/);
    report.installedApkSha256 = f.adb('shell', 'sha256sum', installed).toString().split(/\s+/)[0];
    assert.equal(report.installedApkSha256, report.apkSha256, 'Run the exact frozen candidate APK.');
    appUid = f.adb('shell', 'run-as', 'com.vstab', 'id', '-u').toString().trim(); assert.match(appUid, /^\d+$/);
    await connectLocal();
    report.initialUrl = await client.evaluate('location.href');
    const initial = guests(); assert.equal(initial.length, 1, 'Observe exactly one app-owned QEMU process.');
    report.guestBefore = guestIdentity(initial[0]); capture('01-local-linux-running');
    androidUi('before-home');
    f.adb('shell', 'input', 'keyevent', 'KEYCODE_HOME'); await f.delay(2000);
    assert.doesNotMatch(windowFocus(), /com\.vstab\//, 'Home backgrounds the app.');
    assertSameGuest(report.guestBefore, 'Home'); capture('02-home-linux-still-running');
    report.checks.homeKeepsTheSameLinuxProcessRunning = true;
    foregroundApp();
    await until(() => /com\.vstab\//.test(windowFocus()), 'The app did not return to the foreground.', 15000);
    await client.waitFor('!!document.querySelector(".part.statusbar")');
    assert.equal(await client.evaluate('location.href'), report.initialUrl, 'Home/resume keeps the workspace.');
    assertSameGuest(report.guestBefore, 'Resume');
    await closeThroughAndroidBack();
    if (process.argv.includes('--swipe')) await swipeLastTask();
    else report.recentsSwipe = 'Not requested; use --swipe to qualify Android task removal.';
    report.result = 'passed';
  } catch (error) {
    failure = error; report.result = 'failed'; report.error = error.stack || error.message;
    try { capture('failure'); } catch {}
  } finally {
    client?.close();
    fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n');
  }
  if (failure) throw failure;
  console.log(JSON.stringify({passed: true, output, apkSha256: report.apkSha256, checks: report.checks}));
}

main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
