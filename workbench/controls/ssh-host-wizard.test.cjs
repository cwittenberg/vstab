'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {collectSshHost} = require('./src/ssh-host-wizard.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness(picker = async () => ({identityFile: '~/.ssh/keys/1234-5678.key'})) {
  const inputs = [], requests = [];
  const back = {};
  const createInput = () => {
    const events = new Map();
    const input = {selectedItems: [], disposed: false, visible: false,
      onDidAccept: listen('accept'), onDidHide: listen('hide'), onDidTriggerButton: listen('button'), onDidChangeValue: listen('change'),
      show() { this.visible = true; inputs.push(this); },
      hide() { this.visible = false; fire('hide'); },
      dispose() { this.disposed = true; },
      enter(value) {
        if (this.items) this.selectedItems = this.items.filter(item => item.value === value);
        else { this.value = value; fire('change', value); }
        fire('accept');
      },
      back() { assert.ok(this.buttons.includes(back)); fire('button', back); },
      cancel() { this.hide(); }
    };
    function listen(name) { return callback => {
      events.set(name, callback);
      return {dispose() { if (events.get(name) === callback) events.delete(name); }};
    }; }
    function fire(name, value) { events.get(name)?.(value); }
    return input;
  };
  const vscode = {QuickInputButtons: {Back: back}, window: {createInputBox: createInput, createQuickPick: createInput}};
  const native = {async request(method, params) { requests.push({method, params}); return picker(method, params); }};
  const promise = collectSshHost(vscode, native);
  return {inputs, requests, promise, get current() { return inputs.at(-1); },
    async enter(value) { this.current.enter(value); await tick(); },
    async back() { this.current.back(); await tick(); }};
}

async function connectionDetails(h, {host = 'example.org', user = 'developer', port = '22'} = {}) {
  await h.enter(host); await h.enter(user); await h.enter(port);
}

test('key setup waits for the Android picker, then saves an identity shared with Linux', async () => {
  let complete;
  const h = harness(() => new Promise(resolve => { complete = resolve; }));
  await connectionDetails(h, {port: '2222'});
  assert.deepEqual(h.current.items.map(item => item.value), ['key', 'password']);
  await h.enter('key');
  assert.deepEqual(h.requests, [{method: 'ssh.pickKey', params: undefined}]);
  let settled = false;
  h.promise.then(() => { settled = true; });
  await tick(); assert.equal(settled, false);
  complete({identityFile: '~/.ssh/keys/1234-5678.key'});
  assert.deepEqual(await h.promise, {command: 'ssh -p 2222 -l "developer" -i "~/.ssh/keys/1234-5678.key" -o IdentitiesOnly=yes "example.org"'});
  assert.ok(h.inputs.every(input => input.disposed && !input.visible));
});

test('password setup asks for the password only when connecting and never opens the picker', async () => {
  const h = harness(); await connectionDetails(h); await h.enter('password');
  assert.deepEqual(await h.promise, {command: 'ssh -p 22 -l "developer" -o PreferredAuthentications=password "example.org"'});
  assert.deepEqual(h.requests, []);
});

test('password connections accept an IPv6 address and normalize the port', async () => {
  const h = harness(); await connectionDetails(h, {host: ' [2001:db8::10] ', port: '0022'}); await h.enter('password');
  assert.deepEqual(await h.promise, {command: 'ssh -p 22 -l "developer" -o PreferredAuthentications=password "2001:db8::10"'});
  assert.deepEqual(h.requests, []);
});

test('Back preserves previous answers and allows correcting the username and port', async () => {
  const h = harness(); await connectionDetails(h, {port: '2222'});
  await h.back(); assert.equal(h.current.value, '2222'); assert.equal(h.current.step, 3);
  await h.back(); assert.equal(h.current.value, 'developer'); assert.equal(h.current.step, 2);
  await h.enter('alice'); assert.equal(h.current.value, '2222');
  await h.enter('2022'); await h.enter('password');
  assert.deepEqual(await h.promise, {command: 'ssh -p 2022 -l "alice" -o PreferredAuthentications=password "example.org"'});
});

test('Escape at any step cancels without opening a picker or creating a host', async t => {
  const answers = ['example.org', 'developer', '22'];
  for (let cancelAt = 0; cancelAt < 4; cancelAt++) await t.test(`step ${cancelAt + 1}`, async () => {
    const h = harness();
    for (let step = 0; step < cancelAt; step++) await h.enter(answers[step]);
    h.current.cancel();
    assert.equal(await h.promise, undefined);
    assert.deepEqual(h.requests, []);
    assert.ok(h.inputs.every(input => input.disposed));
  });
});

test('invalid hostname, username and port stay in place with actionable validation', async () => {
  const h = harness();
  for (const value of ['', 'ssh user@example.org', '-oProxyCommand=malicious', 'bad\nhost', 'example.org/path']) {
    await h.enter(value); assert.equal(h.current.step, 1); assert.match(h.current.validationMessage, /hostname or IP/);
  }
  await h.enter('localhost');
  for (const value of ['', 'user name', 'user@host', 'user/dir', 'user\nother']) {
    await h.enter(value); assert.equal(h.current.step, 2); assert.match(h.current.validationMessage, /username/);
  }
  await h.enter('developer');
  for (const value of ['', '0', '65536', '22.5', '-1', '22;exit']) {
    await h.enter(value); assert.equal(h.current.step, 3); assert.match(h.current.validationMessage, /between 1 and 65535/);
  }
  await h.enter('65535'); await h.enter('password');
  assert.match((await h.promise).command, /^ssh -p 65535 /);
});

test('cancelling Android key selection leaves the host uncreated', async () => {
  const h = harness(async () => { throw Object.assign(new Error('Picker cancelled'), {code: 'Cancelled'}); });
  await connectionDetails(h); await h.enter('key');
  assert.equal(await h.promise, undefined);
  assert.equal(h.requests.length, 1);
});

test('key import errors are surfaced instead of proceeding with an unconfigured host', async () => {
  const failure = new Error('Choose an OpenSSH or PEM private key file.');
  const h = harness(async () => { throw failure; });
  const rejected = assert.rejects(h.promise, error => error === failure);
  await connectionDetails(h); await h.enter('key'); await rejected;
});

test('a malformed native identity path cannot introduce configuration or command options', async () => {
  const h = harness(async () => ({identityFile: '~/.ssh/keys/key.key\nHost injected'}));
  const rejected = assert.rejects(h.promise, /not imported/);
  await connectionDetails(h); await h.enter('key'); await rejected;
});
