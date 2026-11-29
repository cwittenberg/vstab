#!/usr/bin/env node
'use strict';
// Send ordinary shell commands through the real Android integrated terminal.
// Observe xterm's rendered spans; never write to its model or manufacture output.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const f = require('./feature-proof.cjs');
const root = path.resolve(__dirname, '..');

function renderedExpression() {
  return `(() => {
    const terminal = document.querySelector('.terminal-wrapper.active .xterm');
    if (!terminal) return null;
    return {rows: [...terminal.querySelectorAll('.xterm-rows > div')].map(row => {
      let position = 0;
      const spans = [...row.querySelectorAll('span')].filter(span => !span.querySelector('span')).map(span => {
        const text = span.textContent.replaceAll('\\u00a0', ' ');
        const style = getComputedStyle(span), start = position;
        position += text.length;
        return {text, start, end: position, color: style.color, background: style.backgroundColor,
          fontWeight: style.fontWeight, decoration: style.textDecorationLine, classes: span.className,
          inlineStyle: span.getAttribute('style') || ''};
      });
      return {text: spans.map(span => span.text).join(''), spans};
    }), canvas: !!terminal.querySelector('canvas')};
  })()`;
}

function token(rows, text, anchored = false) {
  for (const row of rows) {
    const start = anchored ? (row.text.startsWith(text) ? 0 : -1) : row.text.indexOf(text);
    if (start < 0) continue;
    return {row: row.text, spans: row.spans.filter(span => span.end > start && span.start < start + text.length)};
  }
  return null;
}

function everySpan(observation, predicate, message) {
  assert.ok(observation?.spans.length, 'Missing rendered output: ' + message);
  assert.ok(observation.spans.every(predicate), message + ': ' + JSON.stringify(observation));
}

function paletteColor(span, index) {
  if (new RegExp('\\bxterm-fg-' + index + '\\b').test(span.classes)) return true;
  // xterm raises low-contrast foregrounds with inline colors. Check the
  // rendered hue as well, so accessibility adjustments do not hide ANSI support.
  if (!/(?:^|;)color:/.test(span.inlineStyle)) return false;
  const channels = span.color.match(/^rgb\((\d+), (\d+), (\d+)\)$/)?.slice(1).map(Number);
  if (!channels) return false;
  const [r, g, b] = channels;
  if (index === 196) return r > g && r > b;
  if (index === 46) return g > r && g > b;
  if (index === 21) return b > r && b > g;
  return [
    () => Math.max(r, g, b) - Math.min(r, g, b) < 3,
    () => r > g && r > b,
    () => g > r && g > b,
    () => r > b && g > b,
    () => b > r && b > g,
    () => r > g && b > g,
    () => g > r && b > r,
    () => Math.max(r, g, b) - Math.min(r, g, b) < 3
  ][index % 8]();
}

async function main() {
  assert.ok(process.env.VSTAB_ANDROID_SERIAL && process.env.VSTAB_CDP_PORT,
    'Select the Android fixture and its WebView explicitly.');
  assert.match(process.env.VSTAB_CANDIDATE_SHA256 || '', /^[a-f0-9]{64}$/,
    'Provide the exact installed candidate SHA-256.');
  const output = path.resolve(process.env.VSTAB_PROOF_OUTPUT || path.join(root, 'artifacts/terminal-ansi'));
  fs.mkdirSync(output, {recursive: true});
  const installed = f.adb('shell', 'pm', 'path', 'com.vstab').toString().trim().split('\n')[0].replace(/^package:/, '');
  const apkSha256 = f.adb('shell', 'sha256sum', installed).toString().split(/\s+/)[0];
  assert.equal(apkSha256, process.env.VSTAB_CANDIDATE_SHA256);
  const report = {schema: 1, capturedAt: new Date().toISOString(), apkSha256,
    emulator: process.env.VSTAB_ANDROID_SERIAL, checks: {}, observations: {},
    method: 'Real Android workbench keyboard input and Bash output; rendered xterm DOM styles and adb device pixels.',
    limits: ['Android x86_64 emulator; physical ARM64 tablet is not established.']};
  let client;
  try {
    client = await f.CDP.connect();
    assert.equal(await client.evaluate('location.hostname'), 'localhost');
    assert.equal(await client.evaluate('document.visibilityState'), 'visible');
    await f.command(client, 'Terminal: Create New Terminal');
    await client.waitFor('!!document.querySelector(".terminal-wrapper.active .xterm-screen")');
    await client.waitFor(`(() => { const view = ${renderedExpression()}; return view?.rows.some(row => /[^ ]+@[^: ]+:.*\\$ /.test(row.text)); })()`, 90000);
    const initial = await client.evaluate(renderedExpression());
    assert.ok(initial.rows.some(row => row.spans.length), 'The Android DOM renderer must expose actual rendered text.');
    const prompt = initial.rows.findLast(row => /^[^ ]+@[^: ]+:.*\$ /.test(row.text));
    assert.ok(prompt, 'A fresh Bash prompt must be visible.');
    const match = prompt.text.match(/^([^ ]+@[^: ]+):(.*)\$ /);
    const user = token([prompt], match[1], true), cwd = token([prompt], match[2]);
    everySpan(user, span => /\bxterm-fg-(?:2|10)\b/.test(span.classes), 'Username and hostname use ANSI green.');
    everySpan(cwd, span => /\bxterm-fg-(?:4|12)\b/.test(span.classes), 'Working directory uses ANSI blue.');
    report.observations.prompt = {user, cwd};
    report.checks.coloredDefaultPrompt = true;
    report.checks.realIntegratedTerminal = true;

    // Suppress command echo while printing a compact table. Labels begin output
    // rows, and every assertion also checks their actual rendered attributes.
    await f.terminal(client, "stty -echo; clear; printf 'VStab terminal ANSI colors\\n'");
    const commands = [
      "for n in 30 31 32 33 34 35 36 37; do printf '\\e[%smANSI%s\\e[0m ' $n $n; done; printf '\\n'",
      "for n in 90 91 92 93 94 95 96 97; do printf '\\e[%smANSI%s\\e[0m ' $n $n; done; printf '\\n'",
      "for n in 196 46 21; do printf '\\e[38;5;%smINDEX%s\\e[0m ' $n $n; done; printf '\\n'",
      "printf '\\e[38;2;17;153;221mTRUECOLOR\\e[0m RESET\\n'",
      "printf '\\e[41mBG_RED\\e[0m \\e[48;5;46mBG_256\\e[0m \\e[48;2;70;40;120mBG_RGB\\e[0m\\n'",
      "printf '\\e[1mBOLD\\e[0m \\e[4mUNDERLINE\\e[0m RESET_STYLE\\n'",
      "printf 'TERM=%s COLORTERM=%s\\n' \"$TERM\" \"$COLORTERM\"; stty echo"
    ];
    // One shell submission avoids a prompt between table rows and keeps the
    // complete color table visible even when the terminal panel is short.
    await f.terminal(client, commands.join('; '));
    await client.waitFor(`(() => { const view = ${renderedExpression()}; return view?.rows.some(row => row.text.startsWith('TERM=')); })()`);
    await f.delay(350);
    const final = await client.evaluate(renderedExpression());
    const rows = final.rows;
    report.observations.rows = rows;
    for (const code of [30,31,32,33,34,35,36,37,90,91,92,93,94,95,96,97]) {
      const index = code < 90 ? code - 30 : code - 90 + 8;
      const value = token(rows, 'ANSI' + code);
      everySpan(value, span => paletteColor(span, index), 'ANSI foreground ' + code);
    }
    report.checks.all16AnsiColors = true;
    for (const index of [196,46,21]) {
      everySpan(token(rows, 'INDEX' + index), span => paletteColor(span, index), '256-color foreground ' + index);
    }
    report.checks.indexed256Colors = true;
    everySpan(token(rows, 'TRUECOLOR', true), span => span.color === 'rgb(17, 153, 221)', '24-bit foreground RGB');
    report.checks.truecolorForeground = true;
    everySpan(token(rows, 'BG_RED', true), span => /\bxterm-bg-1\b/.test(span.classes), 'ANSI background');
    everySpan(token(rows, 'BG_256'), span => /\bxterm-bg-46\b/.test(span.classes), '256-color background');
    everySpan(token(rows, 'BG_RGB'), span => span.background === 'rgb(70, 40, 120)', '24-bit background RGB');
    report.checks.ansi256AndTruecolorBackgrounds = true;
    everySpan(token(rows, 'BOLD', true), span => Number(span.fontWeight) >= 600, 'Bold style');
    everySpan(token(rows, 'UNDERLINE'), span => span.decoration.includes('underline'), 'Underline style');
    const resetColor = token(rows, 'RESET'), resetStyle = token(rows, 'RESET_STYLE');
    everySpan(resetColor, span => !/\bxterm-fg-\d+\b/.test(span.classes) && span.color !== 'rgb(17, 153, 221)', 'Color reset');
    everySpan(resetStyle, span => Number(span.fontWeight) < 600 && !span.decoration.includes('underline'), 'Style reset');
    report.checks.boldUnderlineAndReset = true;
    assert.ok(rows.some(row => row.text.startsWith('TERM=xterm-256color COLORTERM=truecolor')),
      'Shell advertises xterm-256color and truecolor.');
    assert.ok(rows.every(row => !row.text.includes('\x1b')), 'ANSI escapes must be interpreted, never printed raw.');
    report.checks.terminalEnvironment = true;
    report.checks.noRawEscapes = true;

    const ime = f.adb('shell', 'dumpsys', 'input_method').toString();
    if (/\bmInputShown=true\b/.test(ime)) f.adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    await f.delay(650);
    const screenshot = path.join(output, 'terminal-ansi.png');
    fs.writeFileSync(screenshot, f.adb('exec-out', 'screencap', '-p'));
    report.screenshot = path.relative(root, screenshot);
    report.result = 'passed';
    console.log(JSON.stringify({passed: true, output, checks: report.checks}));
  } catch (error) {
    report.result = 'failed';
    report.error = error.message;
    throw error;
  } finally {
    // Restore echo even if a rendering assertion fails after the shell command.
    try { if (client) await f.terminal(client, 'stty echo'); } catch {}
    client?.close();
    fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n');
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
