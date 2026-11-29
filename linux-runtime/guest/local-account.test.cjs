'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {prepareLocalAccount} = require('./supervisor.cjs');

function fixture(username = 'developer', group = 'developer', home = '/home/developer') {
  const state = {passwd: `root:x:0:0:root:/root:/bin/bash\n${username}:x:1000:1000::${home}:/bin/bash\n`,
    group: `root:x:0:\n${group}:x:1000:\n`, commands: [], writes: []};
  state.options = {
    read: filename => filename === '/etc/passwd' ? state.passwd : state.group,
    run: (command, args) => {
      state.commands.push([command, args]);
      if (command.endsWith('/groupmod')) state.group = state.group.replace('developer:x:1000:', 'dev:x:1000:');
      if (command.endsWith('/usermod')) state.passwd = state.passwd.replace('developer:x:1000:', 'dev:x:1000:');
    },
    write: (...args) => state.writes.push(args)
  };
  return state;
}

test('legacy login and group are renamed without moving the home or changing UID/GID', () => {
  const f = fixture();
  assert.deepEqual(prepareLocalAccount(f.options), {username: 'dev', home: '/home/developer'});
  assert.equal(f.passwd, 'root:x:0:0:root:/root:/bin/bash\ndev:x:1000:1000::/home/developer:/bin/bash\n');
  assert.match(f.group, /dev:x:1000:/);
  assert.deepEqual(f.commands, [['/usr/sbin/groupmod', ['--new-name', 'dev', 'developer']],
    ['/usr/sbin/usermod', ['--login', 'dev', 'developer']]]);
  assert.deepEqual(f.writes, [['/etc/sudoers.d/vstab-developer', 'dev ALL=(ALL:ALL) NOPASSWD: ALL\n', 0o440]]);
  f.commands.length = 0;
  assert.deepEqual(prepareLocalAccount(f.options), {username: 'dev', home: '/home/developer'});
  assert.deepEqual(f.commands, []);
});

test('fresh dev account retains its standard home without account mutations', () => {
  const f = fixture('dev', 'dev', '/home/dev');
  assert.deepEqual(prepareLocalAccount(f.options), {username: 'dev', home: '/home/dev'});
  assert.deepEqual(f.commands, []);
});

for (const [username, group] of [['developer', 'dev'], ['dev', 'developer']]) {
  test(`interrupted rename resumes with ${username} login and ${group} group`, () => {
    const f = fixture(username, group);
    assert.equal(prepareLocalAccount(f.options).username, 'dev');
    assert.equal(f.commands.length, 1);
    assert.match(f.passwd, /dev:x:1000:1000:/);
    assert.match(f.group, /dev:x:1000:/);
  });
}

test('a conflicting dev account or group is rejected before modifying either account', () => {
  for (const field of ['passwd', 'group']) {
    const f = fixture();
    f[field] += field === 'passwd' ? 'dev:x:2000:2000::/home/other:/bin/bash\n' : 'dev:x:2000:\n';
    assert.throws(() => prepareLocalAccount(f.options), /local_account_conflict/);
    assert.deepEqual(f.commands, []);
    assert.deepEqual(f.writes, []);
  }
});

test('unexpected UID1000 ownership and primary group are preserved without mutation', () => {
  for (const f of [fixture('custom'), fixture('developer', 'custom'), fixture('developer', 'developer', '/root')]) {
    assert.throws(() => prepareLocalAccount(f.options), /local_account_conflict/);
    assert.deepEqual(f.commands, []);
    assert.deepEqual(f.writes, []);
  }
});
