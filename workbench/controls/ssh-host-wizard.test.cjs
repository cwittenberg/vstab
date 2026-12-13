'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {collectSshHost} = require('./src/ssh-host-wizard.cjs');

test('Add SSH Host opens the single native form and returns the saved host', async () => {
  const params = {profileId: 'saved-host', state: {profiles: [{id: 'saved-host', hasIdentity: true}]}};
  const calls = [];
  assert.equal(await collectSshHost({}, {async request(method) { calls.push(method); return params; }}), params);
  assert.deepEqual(calls, ['ssh.showAddHost']);
});

test('cancelling the form does not create a host', async () => {
  const calls = [];
  assert.equal(await collectSshHost({}, {async request(method) {
    calls.push(method); throw Object.assign(new Error('Cancelled'), {code: 'Cancelled'});
  }}), undefined);
  assert.deepEqual(calls, ['ssh.showAddHost']);
});

test('native form failures are reported to the ordinary command error handler', async () => {
  const error = Object.assign(new Error('The SSH form could not open.'), {code: 'Unavailable'});
  await assert.rejects(collectSshHost({}, {async request() { throw error; }}), result => result === error);
});
