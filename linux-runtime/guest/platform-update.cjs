'use strict';
// Platform-owned component updates. Publisher packages and user homes are never targets.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const CORE = '/opt/code-server/lib/vscode/out';
const PLATFORM = '/usr/local/share/vstab/platform-updates';
const METADATA = '/usr/local/share/vstab/guest-build.json';
const OVERLAY = '/usr/local/share/vstab/core-overlay.json';
const SUPERVISOR = '/usr/local/lib/vstab/supervisor.cjs';
const UPDATER = '/usr/local/lib/vstab/platform-update.cjs';
const HASH = /^[a-f0-9]{64}$/;
function rootPath(options, filename) {
  const base = options.root || '/', result = path.join(base, filename);
  const relative = path.relative(base, path.dirname(result));
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw Error('platform_path_escape');
  let current = base;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      const stat = fs.lstatSync(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('platform_parent_type');
    } catch (error) { if (error.code === 'ENOENT') break; throw error; }
  }
  return result;
}
function shaFile(filename) {
  const hash = crypto.createHash('sha256'), fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const buffer = Buffer.allocUnsafe(65536);
  try { let n; while ((n = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, n)); }
  finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
function shaBytes(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function regular(filename, options = {}) {
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('platform_file_type');
  if (!options.root && stat.uid !== 0) throw Error('platform_file_owner');
  return stat;
}
function mkdir(filename, mode = 0o755) { fs.mkdirSync(filename, {recursive: true, mode}); }
function syncDir(directory) { const fd = fs.openSync(directory, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
function atomic(filename, data, mode = 0o644) {
  mkdir(path.dirname(filename));
  const temporary = filename + '.platform-part';
  const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, mode);
  try { fs.writeFileSync(fd, data); fs.fchmodSync(fd, mode); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temporary, filename); syncDir(path.dirname(filename));
}
function safeRelative(name) { return typeof name === 'string' && name.length > 0 && !name.includes('\\') && !name.includes('\0') && !name.startsWith('/') && name.split('/').every(p => p !== '' && p !== '.' && p !== '..'); }
function identity(metadata) {
  const result = {};
  for (const key of ['metadataSchema', 'platformApiVersion', 'dataSchemaVersion', 'userDataMode', 'upgradePolicy', 'logicalDiskBytes', 'serverVersion', 'codeVersion', 'components']) result[key] = metadata[key];
  return result;
}
function buildId(metadata) { return shaBytes(JSON.stringify(identity(metadata))); }
function readMetadata(options = {}) {
  const filename = rootPath(options, METADATA); regular(filename, options);
  const m = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (m.schema !== 1 || m.metadataSchema !== 1 || m.platformApiVersion !== 1 || m.dataSchemaVersion !== 1 || m.userDataMode !== 'whole-root' || !HASH.test(m.guestBuildId || '') || buildId(m) !== m.guestBuildId) throw Error('platform_metadata_identity');
  return m;
}
function validateExpected(expected) {
  if (expected.schema !== 1 || !HASH.test(expected.editorCoreSha256 || '') || expected.platformApiVersion !== 1 || expected.dataSchemaVersion !== 1 || !expected.files || !expected.bases) throw Error('platform_manifest_invalid');
  let count = 0;
  const canonical = [];
  for (const name of Object.keys(expected.files).sort()) {
    const record = expected.files[name];
    if (!safeRelative(name) || !HASH.test(record.sha256 || '') || !Number.isSafeInteger(record.bytes) || record.bytes < 0 || record.bytes > 64 * 1024 * 1024) throw Error('platform_inventory_invalid');
    canonical.push(`${name}\t${record.sha256}\t${record.bytes}\n`); count++;
  }
  if (!count || count > 4096 || shaBytes(canonical.join('')) !== expected.editorCoreSha256) throw Error('platform_inventory_identity');
}
function compatible(metadata, expected, options = {}) {
  validateExpected(expected);
  if (metadata.codeVersion !== expected.codeVersion || metadata.serverVersion !== expected.serverVersion || metadata.nodeVersion !== expected.nodeVersion) throw Error('platform_base_version');
  const arch = options.arch || ({x64: 'x86_64', arm64: 'arm64-v8a'})[process.arch];
  const base = expected.bases[arch];
  if (!base || metadata.components.serverArchiveSha256 !== base.codeServerArchiveSha256 || metadata.components.kernelSha256 !== base.kernelSha256 || metadata.components.debianPackageInventorySha256 !== base.debianPackageInventorySha256) throw Error('platform_base_identity');
  if (!options.root && metadata.nodeVersion !== process.version) throw Error('platform_node_identity');
}
function verifyCore(directory, files) {
  const seen = [];
  function visit(current, prefix = '') {
    for (const name of fs.readdirSync(current)) {
      const filename = path.join(current, name), relative = prefix + name, stat = fs.lstatSync(filename);
      if (stat.isSymbolicLink()) throw Error('platform_core_symlink');
      if (stat.isDirectory()) visit(filename, relative + '/');
      else if (stat.isFile()) {
        const expected = files[relative];
        if (!expected || stat.size !== expected.bytes || shaFile(filename) !== expected.sha256) throw Error('platform_core_inventory');
        seen.push(relative);
      } else throw Error('platform_core_type');
    }
  }
  visit(directory);
  if (seen.length !== Object.keys(files).length) throw Error('platform_core_missing');
}
function inspect(expected, options = {}) {
  const metadata = readMetadata(options); compatible(metadata, expected, options);
  const pending = rootPath(options, PLATFORM + '/pending.json');
  if (!options.ignorePending && fs.existsSync(pending)) return {status: 'pending', guestBuildId: metadata.guestBuildId};
  if (metadata.editorCoreSha256 !== expected.editorCoreSha256 || metadata.capabilities?.localProcessHost !== true) return {status: 'upgrade-required', guestBuildId: metadata.guestBuildId};
  for (const [name, filename] of [['supervisor.cjs', SUPERVISOR], ['platform-update.cjs', UPDATER], ['core-overlay.json', OVERLAY]]) {
    const actual = rootPath(options, filename), record = expected.entries?.[name];
    if (!record || metadata.components.integrationFiles?.[filename] !== record.sha256 && filename !== OVERLAY || !fs.existsSync(actual) || shaFile(actual) !== record.sha256) return {status: 'upgrade-required', guestBuildId: metadata.guestBuildId};
  }
  verifyCore(rootPath(options, CORE), expected.files);
  const overlay = rootPath(options, OVERLAY); regular(overlay, options);
  if (shaFile(overlay) !== metadata.components.coreOverlaySha256) throw Error('platform_overlay_identity');
  const actual = JSON.parse(fs.readFileSync(overlay, 'utf8'));
  if (actual.editorCoreSha256 !== expected.editorCoreSha256 || actual.capabilities?.localProcessHost !== true) throw Error('platform_overlay_capability');
  return {status: 'current', guestBuildId: metadata.guestBuildId, editorCoreSha256: metadata.editorCoreSha256, baseGuestBuildId: metadata.baseGuestBuildId || metadata.guestBuildId};
}

// Only regular, manifest-listed USTAR entries are materialized; no extractor has
// authority to follow archive symlinks, hardlinks or paths outside its stage.
async function extract(archive, stage, expectedManifestSha256) {
  let buffer = Buffer.alloc(0), active = null, remaining = 0, padding = 0, manifest;
  const names = new Set();
  function header(block) {
    if (block.every(b => b === 0)) return null;
    const field = (offset, size) => block.subarray(offset, offset + size).toString('utf8').replace(/\0.*$/, '');
    const prefix = field(345, 155), name = (prefix ? prefix + '/' : '') + field(0, 100), type = block[156];
    if (!safeRelative(name) || ![0, 48].includes(type) || names.has(name)) throw Error('platform_archive_entry');
    const sizeText = field(124, 12).trim();
    if (!/^[0-7]+$/.test(sizeText)) throw Error('platform_archive_size');
    const size = parseInt(sizeText, 8);
    if (size > 64 * 1024 * 1024) throw Error('platform_archive_size');
    let checksum = 0; for (let i = 0; i < 512; i++) checksum += i >= 148 && i < 156 ? 32 : block[i];
    if (checksum !== parseInt(field(148, 8).trim(), 8)) throw Error('platform_archive_checksum');
    names.add(name);
    if (!manifest && name !== 'manifest.json') throw Error('platform_manifest_order');
    const record = name === 'manifest.json' ? null : manifest.entries[name];
    if (name !== 'manifest.json' && (!record || record.bytes !== size)) throw Error('platform_archive_inventory');
    if (name === 'manifest.json' && size > 2 * 1024 * 1024) throw Error('platform_manifest_size');
    const filename = path.join(stage, name); mkdir(path.dirname(filename));
    return {name, size, record, fd: fs.openSync(filename, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644), hash: crypto.createHash('sha256')};
  }
  const source = fs.createReadStream(archive).pipe(zlib.createGunzip());
  try {
    for await (const chunk of source) {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length) {
        if (padding) { const n = Math.min(padding, buffer.length); buffer = buffer.subarray(n); padding -= n; if (padding) break; }
        if (!active) {
          if (buffer.length < 512) break;
          active = header(buffer.subarray(0, 512)); buffer = buffer.subarray(512);
          if (!active) { if (buffer.some(b => b !== 0)) throw Error('platform_archive_trailing'); continue; }
          remaining = active.size;
        }
        const n = Math.min(remaining, buffer.length);
        if (n) { const data = buffer.subarray(0, n); fs.writeSync(active.fd, data); active.hash.update(data); remaining -= n; buffer = buffer.subarray(n); }
        if (remaining) break;
        fs.fsyncSync(active.fd); fs.closeSync(active.fd); active.fd = null;
        const digest = active.hash.digest('hex');
        if (active.name === 'manifest.json') {
          if (digest !== expectedManifestSha256) throw Error('platform_manifest_digest');
          manifest = JSON.parse(fs.readFileSync(path.join(stage, active.name), 'utf8'));
          if (!manifest.entries || typeof manifest.entries !== 'object') throw Error('platform_manifest_invalid');
        } else if (digest !== active.record.sha256) throw Error('platform_archive_file_digest');
        padding = (512 - active.size % 512) % 512; active = null;
      }
    }
    if (active || padding || buffer.some(b => b !== 0) || !manifest || names.size !== Object.keys(manifest.entries).length + 1) throw Error('platform_archive_incomplete');
    return manifest;
  } finally { if (active?.fd != null) fs.closeSync(active.fd); source.destroy(); }
}
function transactionPaths(options = {}) {
  const directory = rootPath(options, PLATFORM); mkdir(directory, 0o700); fs.chmodSync(directory, 0o700);
  return {directory, journal: path.join(directory, 'pending.json'), receipt: path.join(directory, 'current.json')};
}
function saveJournal(filename, value) { atomic(filename, JSON.stringify(value, null, 2) + '\n', 0o600); }
function makeUpdatedMetadata(old, manifest, options = {}) {
  const next = structuredClone(old);
  next.baseGuestBuildId = old.baseGuestBuildId || old.guestBuildId;
  next.components.integrationFiles[SUPERVISOR] = manifest.entries['supervisor.cjs'].sha256;
  next.components.integrationFiles[UPDATER] = manifest.entries['platform-update.cjs'].sha256;
  next.components.coreOverlaySha256 = manifest.entries['core-overlay.json'].sha256;
  next.editorCoreSha256 = manifest.editorCoreSha256;
  next.capabilities = {...old.capabilities, localProcessHost: true};
  next.platformOverlay = {schema: 1, editorCoreSha256: manifest.editorCoreSha256, sourceProvenanceSha256: manifest.sourceProvenanceSha256};
  next.guestBuildId = buildId(next);
  return next;
}
async function stage(args, options = {}) {
  if (!options.root && process.getuid() !== 0) throw Error('platform_root_required');
  if (!HASH.test(args.archiveSha256 || '') || !HASH.test(args.manifestSha256 || '')) throw Error('platform_payload_identity');
  const state = transactionPaths(options);
  if (fs.existsSync(state.journal)) throw Error('platform_update_pending');
  if (fs.existsSync(state.receipt)) {
    const previous = JSON.parse(fs.readFileSync(state.receipt, 'utf8'));
    if (previous.status === 'rolled-back' && previous.archiveSha256 === args.archiveSha256) throw Error('platform_previous_update_rolled_back');
  }
  const old = readMetadata(options); compatible(old, args.expected, options);
  const id = args.expected.editorCoreSha256 + '-' + crypto.randomBytes(6).toString('hex');
  const directory = path.join(state.directory, id); mkdir(directory, 0o700);
  try {
    regular(args.archive, {root: options.root || 'upload'});
    const archive = path.join(directory, 'payload.tar.gz'); fs.copyFileSync(args.archive, archive); fs.chmodSync(archive, 0o600);
    if (shaFile(archive) !== args.archiveSha256) throw Error('platform_payload_digest');
    const extracted = path.join(directory, 'payload'); mkdir(extracted, 0o700);
    const manifest = await extract(archive, extracted, args.manifestSha256);
    compatible(old, manifest, options);
    if (manifest.editorCoreSha256 !== args.expected.editorCoreSha256 || JSON.stringify(manifest.files) !== JSON.stringify(args.expected.files)) throw Error('platform_payload_target');
    const allowed = new Set(['supervisor.cjs', 'platform-update.cjs', 'core-overlay.json', ...Object.keys(manifest.files).map(n => 'core/' + n)]);
    if (Object.keys(manifest.entries).length !== allowed.size || Object.keys(manifest.entries).some(n => !allowed.has(n))) throw Error('platform_payload_scope');
    verifyCore(path.join(extracted, 'core'), manifest.files);
    regular(rootPath(options, SUPERVISOR), options);
    const beforeNode = shaFile(rootPath(options, '/opt/code-server/lib/node'));
    const journal = {schema: 1, phase: 'prepared', directory: id, oldMetadata: old, nextMetadata: makeUpdatedMetadata(old, manifest, options), expected: args.expected, manifest, archiveSha256: args.archiveSha256, manifestSha256: args.manifestSha256,
      previousSupervisorSha256: shaFile(rootPath(options, SUPERVISOR)), preservedNodeSha256: beforeNode};
    atomic(path.join(directory, 'supervisor.previous.cjs'), fs.readFileSync(rootPath(options, SUPERVISOR)));
    if (fs.existsSync(rootPath(options, OVERLAY))) atomic(path.join(directory, 'overlay.previous.json'), fs.readFileSync(rootPath(options, OVERLAY)));
    saveJournal(state.journal, journal);
    finishPrepared(journal, state.journal, options);
    fs.unlinkSync(archive); syncDir(directory);
    return {status: 'staged', editorCoreSha256: manifest.editorCoreSha256, baseGuestBuildId: old.guestBuildId, restartRequired: true};
  } catch (error) { if (!fs.existsSync(state.journal)) fs.rmSync(directory, {recursive: true, force: true}); throw error; }
}
function readJournal(options = {}) {
  const state = transactionPaths(options); regular(state.journal, options);
  const journal = JSON.parse(fs.readFileSync(state.journal, 'utf8'));
  if (journal.schema !== 1 || !/^[a-f0-9]{64}-[a-f0-9]{12}$/.test(journal.directory)) throw Error('platform_journal_invalid');
  validateExpected(journal.expected);
  if (journal.manifest.editorCoreSha256 !== journal.expected.editorCoreSha256 || buildId(journal.oldMetadata) !== journal.oldMetadata.guestBuildId || buildId(journal.nextMetadata) !== journal.nextMetadata.guestBuildId) throw Error('platform_journal_identity');
  return {state, journal};
}
function finishPrepared(journal, filename, options = {}) {
  if (!['prepared', 'staged'].includes(journal.phase)) throw Error('platform_resume_phase');
  const payload = path.join(rootPath(options, PLATFORM), journal.directory, 'payload');
  verifyCore(path.join(payload, 'core'), journal.expected.files);
  for (const [name, destination] of [['platform-update.cjs', UPDATER], ['supervisor.cjs', SUPERVISOR]]) {
    const source = path.join(payload, name); regular(source, options);
    if (shaFile(source) !== journal.manifest.entries[name].sha256) throw Error('platform_hook_digest');
    atomic(rootPath(options, destination), fs.readFileSync(source));
  }
  journal.phase = 'staged'; saveJournal(filename, journal);
  return {status: 'staged', editorCoreSha256: journal.expected.editorCoreSha256, restartRequired: true};
}
function resume(expected, options = {}) {
  const {state, journal} = readJournal(options);
  if (journal.expected.editorCoreSha256 !== expected.editorCoreSha256) throw Error('platform_pending_other_target');
  return finishPrepared(journal, state.journal, options);
}
function rollback(journal, state, error, options = {}) {
  const directory = path.join(state.directory, journal.directory), current = rootPath(options, CORE), previous = path.join(directory, 'out.previous');
  if (fs.existsSync(previous)) {
    if (fs.existsSync(current)) fs.renameSync(current, path.join(directory, 'out.failed-' + Date.now()));
    fs.renameSync(previous, current); syncDir(path.dirname(current));
  }
  const oldOverlay = path.join(directory, 'overlay.previous.json');
  if (fs.existsSync(oldOverlay)) atomic(rootPath(options, OVERLAY), fs.readFileSync(oldOverlay));
  else if (fs.existsSync(rootPath(options, OVERLAY))) fs.unlinkSync(rootPath(options, OVERLAY));
  atomic(rootPath(options, METADATA), JSON.stringify(journal.oldMetadata, null, 2) + '\n');
  const oldSupervisor = path.join(directory, 'supervisor.previous.cjs');
  if (shaFile(oldSupervisor) !== journal.previousSupervisorSha256) throw Error('platform_rollback_supervisor');
  atomic(rootPath(options, SUPERVISOR), fs.readFileSync(oldSupervisor));
  const result = {schema: 1, status: 'rolled-back', archiveSha256: journal.archiveSha256, guestBuildId: journal.oldMetadata.guestBuildId, failedTarget: journal.expected.editorCoreSha256, reason: String(error.message).replace(/[^a-z0-9_:-]/gi, '_').slice(0, 200)};
  saveJournal(state.receipt, result); fs.unlinkSync(state.journal); syncDir(state.directory);
  return result;
}
function recover(options = {}) {
  const filename = rootPath(options, PLATFORM + '/pending.json');
  if (!fs.existsSync(filename)) return {status: 'none'};
  if (!options.root && process.getuid() !== 0) throw Error('platform_root_required');
  const {state, journal} = readJournal(options);
  const directory = path.join(state.directory, journal.directory), payload = path.join(directory, 'payload');
  const current = rootPath(options, CORE), previous = path.join(directory, 'out.previous'), pending = path.join(payload, 'core');
  try {
    if (journal.phase === 'prepared') finishPrepared(journal, filename, options);
    if (journal.phase === 'staged') {
      verifyCore(pending, journal.expected.files);
      journal.phase = 'switching'; saveJournal(filename, journal);
    }
    if (journal.phase === 'switching') {
      if (!fs.existsSync(previous)) { fs.renameSync(current, previous); syncDir(path.dirname(current)); syncDir(directory); }
      if (!fs.existsSync(current)) { fs.renameSync(pending, current); syncDir(path.dirname(current)); }
      verifyCore(current, journal.expected.files);
      journal.phase = 'metadata'; saveJournal(filename, journal);
    }
    if (journal.phase === 'metadata') {
      verifyCore(current, journal.expected.files);
      if (shaFile(rootPath(options, '/opt/code-server/lib/node')) !== journal.preservedNodeSha256) throw Error('platform_preserved_node_changed');
      const overlay = path.join(payload, 'core-overlay.json');
      if (shaFile(overlay) !== journal.manifest.entries['core-overlay.json'].sha256) throw Error('platform_overlay_digest');
      atomic(rootPath(options, OVERLAY), fs.readFileSync(overlay));
      atomic(rootPath(options, METADATA), JSON.stringify(journal.nextMetadata, null, 2) + '\n');
      const result = inspect(journal.expected, {...options, ignorePending: true});
      saveJournal(state.receipt, {...result, schema: 1, archiveSha256: journal.archiveSha256, rollbackDirectory: journal.directory, previousGuestBuildId: journal.oldMetadata.guestBuildId});
      fs.unlinkSync(filename); syncDir(state.directory);
      return result;
    }
    throw Error('platform_journal_phase');
  } catch (error) { return rollback(journal, state, error, options); }
}
async function boot(args, options = {}) {
  const pending = rootPath(options, PLATFORM + '/pending.json');
  if (fs.existsSync(pending)) recover(options);
  let current = inspect(args.expected, options);
  if (current.status === 'current') return current;
  if (current.status !== 'upgrade-required') throw Error('platform_boot_pending');
  await stage(args, options);
  current = recover(options);
  if (current.status !== 'current') throw Error('platform_boot_rolled_back');
  return current;
}
async function cli(action, args) {
  if (action === 'boot') return boot(args);
  if (action === 'inspect') return inspect(args.expected);
  if (action === 'stage') return stage(args);
  if (action === 'resume') return resume(args.expected);
  if (action === 'recover') return recover();
  throw Error('platform_action_invalid');
}
module.exports = {cli, boot, inspect, stage, recover, resume, extract, buildId, shaFile, validateExpected, makeUpdatedMetadata};
