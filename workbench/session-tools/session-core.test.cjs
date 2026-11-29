'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {SessionManager, namespace, validName, dimensions} = require('./extension/session-core.cjs');
function fixture(options = {}) {
  const spawned = [];
  const pty = {spawn(shell, args, config) {
    const child = {pid: 431 + spawned.length, writes: [], sizes: [], killed: false,
      onData(fn) { this.data = fn; }, onExit(fn) { this.exit = fn; },
      write(data) { this.writes.push(data); }, resize(cols, rows) { this.sizes.push([cols, rows]); }, kill(signal) { this.killed = signal; if (!options.noExit) queueMicrotask(() => this.exit({exitCode: 137})); }};
    spawned.push({shell, args, config, child}); return child;
  }};
  return {spawned, manager: new SessionManager({pty, shell: '/bin/bash', cwd: '/projects/α', env: {HOME: '/home/test'}, terminate: child => child.kill('SIGKILL'), ...options})};
}

test('create/input identities prevent duplicate shells and duplicate command delivery', () => {
  const {manager, spawned} = fixture(), id = crypto.randomUUID(), inputId = crypto.randomUUID();
  manager.create({id, name: 'Build 🌱', cols: 90, rows: 27});
  manager.create({id, name: 'Repeated acknowledgement', cols: 90, rows: 27});
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].config.cwd, '/projects/α');
  assert.equal(spawned[0].config.name, 'xterm-256color');
  assert.deepEqual(spawned[0].config.env, {HOME: '/home/test', TERM: 'xterm-256color',
    COLORTERM: 'truecolor', VSTAB_SESSION_ID: id});
  assert.equal(manager.input({sessionId: id, inputId, data: 'make\r'}).delivered, true);
  assert.equal(manager.input({sessionId: id, inputId, data: 'make\r'}).delivered, false);
  assert.deepEqual(spawned[0].child.writes, ['make\r']);
});

test('rename and resize retain process; exit retains transcript; only explicit stop kills', () => {
  const {manager, spawned} = fixture();
  const session = manager.create({name: 'Shell', cols: 80, rows: 24});
  const child = spawned[0].child;
  child.data('hello Ω\r\n'); manager.rename({sessionId: session.id, name: 'Tests'});
  manager.resize({sessionId: session.id, cols: 132, rows: 44});
  assert.equal(manager.list()[0].name, 'Tests'); assert.equal(manager.list()[0].pid, session.pid);
  assert.deepEqual(child.sizes, [[132, 44]]); assert.equal(child.killed, false);
  child.exit({exitCode: 2});
  assert.equal(manager.get(session.id).replay, 'hello Ω\r\n');
  assert.equal(manager.list()[0].exitCode, 2);
  assert.throws(() => manager.input({sessionId: session.id, inputId: crypto.randomUUID(), data: 'x'}), /exited/);
  manager.stop({sessionId: session.id}); assert.deepEqual(manager.list(), []);
});

test('ANSI basic, indexed and RGB colors survive chunked live output and replay', () => {
  const {manager, spawned} = fixture();
  const session = manager.create({name: 'Colors', cols: 80, rows: 24});
  const chunks = ['\x1b[31mred\x1b[0m ', '\x1b[38;5;208morange\x1b[0m ',
    '\x1b[38;2;12;', '34;56mRGB Ω\x1b[0m\r\n'];
  const events = [];
  manager.on('data', event => events.push(event));
  for (const chunk of chunks) spawned[0].child.data(chunk);
  assert.deepEqual(events.map(event => event.data), chunks);
  assert.deepEqual(events.map(event => event.sequence), [1, 2, 3, 4]);
  assert.equal(manager.get(session.id).replay, chunks.join(''));
});

test('resource bounds, Unicode replay boundaries and invalid requests', async () => {
  const {manager, spawned} = fixture({maxSessions: 1, replayLimit: 5});
  const session = manager.create({name: 'Shell', cols: 80, rows: 24});
  spawned[0].child.data('hello🌱abcd');
  assert.equal(manager.get(session.id).replay, 'abcd');
  assert.throws(() => manager.create({name: 'Second'}), /existing session/);
  assert.throws(() => manager.input({sessionId: session.id, inputId: crypto.randomUUID(), data: 'x'.repeat(17000)}), /Invalid terminal input/);
  for (const name of ['', '\nunsafe', 'x'.repeat(81)]) assert.throws(() => validName(name));
  for (const size of [[1, 20], [80, 0], [501, 10], [80.5, 10]]) assert.throws(() => dimensions(...size));
  await manager.stop({sessionId: session.id}); assert.equal(spawned[0].child.killed, 'SIGKILL');
  assert.notEqual(namespace('/project/a', '/home/x'), namespace('/project/b', '/home/x'));
  assert.notEqual(namespace('/project/a', '/home/x'), namespace('/project/a', '/home/y'));
});


test('Stop retains the live session until actual exit, shares acknowledgements and rejects input', async () => {
  const {manager, spawned} = fixture({noExit: true});
  const session = manager.create({name: 'Ignored HUP', cols: 80, rows: 24});
  const stopped = []; manager.on('stopped', event => stopped.push(event.sessionId));
  const first = manager.stop({sessionId: session.id});
  const second = manager.stop({sessionId: session.id});
  assert.equal(first, second); assert.equal(spawned[0].child.killed, 'SIGKILL');
  assert.equal(manager.list()[0].stopping, true); assert.deepEqual(stopped, []);
  assert.throws(() => manager.input({sessionId: session.id, inputId: crypto.randomUUID(), data: 'unsafe'}), /stopping/);
  spawned[0].child.exit({exitCode: 137});
  assert.deepEqual(await first, {stopped: true}); assert.deepEqual(manager.list(), []);
  assert.deepEqual(stopped, [session.id]);
});

test('failed termination keeps an inspectable session and permits an explicit retry', async () => {
  const {manager, spawned} = fixture({noExit: true, stopTimeoutMs: 15});
  const session = manager.create({name: 'Retain on timeout', cols: 80, rows: 24});
  await assert.rejects(manager.stop({sessionId: session.id}), /retained; try Stop again/);
  assert.equal(manager.list().length, 1); assert.equal(manager.list()[0].stopping, false);
  assert.match(manager.list()[0].stopError, /termination timed out/);
  const retried = manager.stop({sessionId: session.id});
  spawned[0].child.exit({exitCode: 137});
  await retried; assert.deepEqual(manager.list(), []);
});
