'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const update = require('./platform-update.cjs');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const CORE = '/opt/code-server/lib/vscode/out';
const META = '/usr/local/share/vstab/guest-build.json';
const STATE = '/usr/local/share/vstab/platform-updates';
function put(root, name, data) { const p = path.join(root, name); fs.mkdirSync(path.dirname(p), {recursive: true}); fs.writeFileSync(p, data); return p; }
function tar(entries) {
  const chunks = [];
  for (const entry of entries) {
    const bytes = Buffer.from(entry.data), header = Buffer.alloc(512);
    header.write(entry.name, 0, 100); header.write('0000644\0', 100, 8); header.write('0000000\0', 108, 8); header.write('0000000\0', 116, 8);
    header.write(bytes.length.toString(8).padStart(11, '0') + '\0', 124, 12); header.write('00000000000\0', 136, 12);
    header.fill(32, 148, 156); header[156] = (entry.type || '0').charCodeAt(0); header.write('ustar\0', 257, 6);
    let sum = 0; for (const b of header) sum += b;
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    chunks.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  chunks.push(Buffer.alloc(1024)); return zlib.gzipSync(Buffer.concat(chunks));
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vstab-platform-')); t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  put(root, CORE + '/server-main.js', 'old-code');
  put(root, '/opt/code-server/lib/node', 'node-do-not-touch');
  put(root, '/usr/local/lib/vstab/supervisor.cjs', 'old-supervisor');
  put(root, '/home/developer/project/keep.txt', 'user-source');
  put(root, '/home/developer/.ssh/key', 'user-secret-fixture');
  const extension = put(root, '/home/developer/.local/share/vstab/extensions/publisher.extension/preserve.js', 'old-code');
  fs.unlinkSync(extension); fs.linkSync(path.join(root, CORE, 'server-main.js'), extension);
  const files = {'server-main.js': {sha256: hash('new-code'), bytes: 8}, 'shell.sh': {sha256: hash('new-shell'), bytes: 9}};
  const editorCoreSha256 = hash(Object.keys(files).sort().map(n => `${n}\t${files[n].sha256}\t${files[n].bytes}\n`).join(''));
  const base = {codeServerArchiveSha256: 'a'.repeat(64), kernelSha256: 'b'.repeat(64), debianPackageInventorySha256: 'c'.repeat(64)};
  const expected = {schema: 1, platformApiVersion: 1, dataSchemaVersion: 1, codeVersion: '1.146.0', serverVersion: '4.146.0', nodeVersion: 'v24.22.1', files, editorCoreSha256, bases: {x86_64: base}, sourceProvenanceSha256: 'd'.repeat(64)};
  const sources = {'core/server-main.js': Buffer.from('new-code'), 'core/shell.sh': Buffer.from('new-shell'), 'supervisor.cjs': Buffer.from('new-supervisor'), 'platform-update.cjs': fs.readFileSync(require.resolve('./platform-update.cjs'))};
  sources['core-overlay.json'] = Buffer.from(JSON.stringify({editorCoreSha256, capabilities: {localProcessHost: true}}));
  const entries = Object.fromEntries(Object.entries(sources).map(([name, data]) => [name, {sha256: hash(data), bytes: data.length}]));
  expected.entries = entries;
  const manifest = {...expected, entries};
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  const bytes = tar([{name: 'manifest.json', data: manifestBytes}, ...Object.entries(sources).map(([name, data]) => ({name, data}))]);
  const archive = put(root, '/upload.tar.gz', bytes);
  const metadata = {schema: 1, metadataSchema: 1, platformApiVersion: 1, dataSchemaVersion: 1, userDataMode: 'whole-root', upgradePolicy: 'preserve-installed-system', logicalDiskBytes: 8589934592, serverVersion: '4.146.0', codeVersion: '1.146.0', components: {serverArchiveSha256: base.codeServerArchiveSha256, kernelSha256: base.kernelSha256, debianPackageInventorySha256: base.debianPackageInventorySha256, integrationFiles: {'/usr/local/lib/vstab/supervisor.cjs': hash('old-supervisor')}}, nodeVersion: 'v24.22.1', capabilities: {diskGrowth: true}};
  metadata.guestBuildId = update.buildId(metadata); put(root, META, JSON.stringify(metadata));
  const args = {expected, archive, archiveSha256: hash(bytes), manifestSha256: hash(manifestBytes)};
  const options = {root, arch: 'x86_64'};
  const snapshot = () => ['/home/developer/project/keep.txt', '/home/developer/.ssh/key', '/home/developer/.local/share/vstab/extensions/publisher.extension/preserve.js', '/opt/code-server/lib/node'].map(n => ({name: n, sha: update.shaFile(path.join(root, n)), ino: fs.statSync(path.join(root, n)).ino}));
  return {root, expected, args, options, metadata, snapshot, before: snapshot()};
}
function journal(f) { const filename = path.join(f.root, STATE, 'pending.json'); return {filename, value: JSON.parse(fs.readFileSync(filename))}; }
function save(j) { fs.writeFileSync(j.filename, JSON.stringify(j.value)); }

test('staging preserves the active core, all home files and hardlinked publisher package; boot activates only platform files', async t => {
  const f = fixture(t);
  assert.equal(update.inspect(f.expected, f.options).status, 'upgrade-required');
  assert.equal((await update.stage(f.args, f.options)).status, 'staged');
  assert.equal(fs.readFileSync(path.join(f.root, CORE, 'server-main.js'), 'utf8'), 'old-code');
  assert.deepEqual(f.snapshot(), f.before);
  assert.equal(update.recover(f.options).status, 'current');
  assert.equal(update.inspect(f.expected, f.options).status, 'current');
  assert.deepEqual(f.snapshot(), f.before);
  const next = JSON.parse(fs.readFileSync(path.join(f.root, META)));
  assert.equal(next.baseGuestBuildId, f.metadata.guestBuildId);
  assert.deepEqual(next.components.kernelSha256, f.metadata.components.kernelSha256);
  assert.equal(next.components.serverArchiveSha256, f.metadata.components.serverArchiveSha256);
  assert.notEqual(next.guestBuildId, f.metadata.guestBuildId);
  assert.ok(fs.existsSync(path.join(f.root, STATE, JSON.parse(fs.readFileSync(path.join(f.root, STATE, 'current.json'))).rollbackDirectory, 'out.previous/server-main.js')));
});

test('boot is idempotent and independently verifies the actual installed runtime inventory', async t => {
  const f = fixture(t); assert.equal((await update.boot(f.args, f.options)).status, 'current');
  assert.equal((await update.boot(f.args, f.options)).status, 'current');
  put(f.root, CORE + '/server-main.js', 'corrupt');
  assert.throws(() => update.inspect(f.expected, f.options), /platform_core_inventory/);
});

test('a bad payload hash cannot change platform or user files', async t => {
  const f = fixture(t);
  await assert.rejects(update.stage({...f.args, archiveSha256: 'e'.repeat(64)}, f.options), /payload_digest/);
  assert.equal(fs.readFileSync(path.join(f.root, CORE, 'server-main.js'), 'utf8'), 'old-code');
  assert.deepEqual(f.snapshot(), f.before);
});

test('a different base OS cannot be silently relabeled as this release', async t => {
  const f = fixture(t); const bad = structuredClone(f.expected); bad.bases.x86_64.kernelSha256 = 'f'.repeat(64);
  await assert.rejects(update.stage({...f.args, expected: bad}, f.options), /platform_base_identity/);
  assert.deepEqual(f.snapshot(), f.before);
});

test('interruption before installing the startup hook resumes from its complete journal', async t => {
  const f = fixture(t); await update.stage(f.args, f.options); const j = journal(f); j.value.phase = 'prepared'; save(j);
  put(f.root, '/usr/local/lib/vstab/supervisor.cjs', 'old-supervisor');
  assert.equal(update.resume(f.expected, f.options).status, 'staged');
  assert.equal(update.recover(f.options).status, 'current'); assert.deepEqual(f.snapshot(), f.before);
});

for (const phase of ['old-renamed', 'new-renamed', 'metadata']) test('interrupted activation recovers after ' + phase, async t => {
  const f = fixture(t); await update.stage(f.args, f.options); const j = journal(f);
  const directory = path.join(f.root, STATE, j.value.directory); j.value.phase = phase === 'metadata' ? 'metadata' : 'switching'; save(j);
  fs.renameSync(path.join(f.root, CORE), path.join(directory, 'out.previous'));
  if (phase !== 'old-renamed') fs.renameSync(path.join(directory, 'payload/core'), path.join(f.root, CORE));
  assert.equal(update.recover(f.options).status, 'current'); assert.deepEqual(f.snapshot(), f.before);
});

test('damaged staged bytes roll back and prevent an automatic retry loop of the same payload', async t => {
  const f = fixture(t); await update.stage(f.args, f.options); const j = journal(f);
  put(f.root, STATE + '/' + j.value.directory + '/payload/core/server-main.js', 'bad');
  assert.equal(update.recover(f.options).status, 'rolled-back');
  assert.equal(fs.readFileSync(path.join(f.root, CORE, 'server-main.js'), 'utf8'), 'old-code');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.root, META))), f.metadata);
  await assert.rejects(update.stage(f.args, f.options), /previous_update_rolled_back/);
  assert.deepEqual(f.snapshot(), f.before);
});

test('component revision is checked even when the editor core identity already matches', async t => {
  const f = fixture(t); await update.boot(f.args, f.options);
  put(f.root, '/usr/local/lib/vstab/supervisor.cjs', 'old-supervisor');
  assert.equal(update.inspect(f.expected, f.options).status, 'upgrade-required');
});

test('archive links and traversal are rejected before extracting unlisted paths', async t => {
  const f = fixture(t); const manifest = Buffer.from(JSON.stringify({entries: {'escape': {sha256: hash('x'), bytes: 1}}}));
  for (const entry of [{name: '../escape', data: 'x'}, {name: 'escape', data: 'x', type: '2'}]) {
    const archive = put(f.root, '/bad.tar.gz', tar([{name: 'manifest.json', data: manifest}, entry]));
    const destination = path.join(f.root, 'extract-' + crypto.randomBytes(2).toString('hex')); fs.mkdirSync(destination);
    await assert.rejects(update.extract(archive, destination, hash(manifest)), /platform_archive_entry/);
  }
});


test('a managed directory redirected into user files is rejected without writing through it', async t => {
  const f = fixture(t);
  const managed = path.join(f.root, '/usr/local/share/vstab');
  const redirected = path.join(f.root, '/home/developer/redirected-platform');
  fs.renameSync(managed, redirected);
  fs.symlinkSync(redirected, managed);
  const before = fs.readFileSync(path.join(redirected, 'guest-build.json'));
  await assert.rejects(update.stage(f.args, f.options), /platform_parent_type/);
  assert.deepEqual(fs.readFileSync(path.join(redirected, 'guest-build.json')), before);
  assert.deepEqual(f.snapshot(), f.before);
});
