'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {prepareAndroidStorageAliases} = require('./supervisor.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vstab-storage-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  return root;
}

test('ordinary Android paths expose the same bytes and writes as the managed shared mount', t => {
  const root = fixture(t), shared = path.join(root, 'mnt/android/shared');
  fs.mkdirSync(path.join(shared, 'Download'), {recursive: true});
  fs.writeFileSync(path.join(shared, 'Download/proof.txt'), 'Android file');
  prepareAndroidStorageAliases(root);
  prepareAndroidStorageAliases(root);
  for (const alias of ['sdcard', 'storage/emulated/0', 'storage/self/primary']) {
    assert.equal(fs.readFileSync(path.join(root, alias, 'Download/proof.txt'), 'utf8'), 'Android file');
    fs.writeFileSync(path.join(root, alias, 'Download/terminal.txt'), alias);
    assert.equal(fs.readFileSync(path.join(shared, 'Download/terminal.txt'), 'utf8'), alias);
  }
});

test('revoked roots remain unavailable through every alias and become usable again after regrant', t => {
  const root = fixture(t), shared = path.join(root, 'mnt/android/shared');
  fs.mkdirSync(shared, {recursive: true});
  prepareAndroidStorageAliases(root);
  fs.rmdirSync(shared);
  for (const alias of ['sdcard', 'storage/emulated/0', 'storage/self/primary']) {
    assert.throws(() => fs.readdirSync(path.join(root, alias)), {code: 'ENOENT'});
    assert.ok(fs.lstatSync(path.join(root, alias)).isSymbolicLink());
  }
  prepareAndroidStorageAliases(root);
  fs.mkdirSync(shared);
  fs.writeFileSync(path.join(shared, 'regranted.txt'), 'current data');
  assert.equal(fs.readFileSync(path.join(root, 'sdcard/regranted.txt'), 'utf8'), 'current data');
});

test('existing directories, files, and redirected parent paths are preserved', t => {
  const root = fixture(t), elsewhere = fixture(t);
  fs.mkdirSync(path.join(root, 'sdcard'));
  fs.writeFileSync(path.join(root, 'sdcard/keep.txt'), 'keep');
  fs.symlinkSync(elsewhere, path.join(root, 'storage'));
  prepareAndroidStorageAliases(root);
  assert.equal(fs.readFileSync(path.join(root, 'sdcard/keep.txt'), 'utf8'), 'keep');
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  assert.equal(fs.readlinkSync(path.join(root, 'storage')), elsewhere);
});
