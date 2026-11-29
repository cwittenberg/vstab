'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const plain = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness(initial = {}, {folder = '/tablet/project', beforeNavigate = async () => true,
    scheme = 'vscode-remote', authority = 'remote', hasWorkspace = true, localWindow = true} = {}) {
  let state = {local: true, folderPath: folder, name: 'Project', message: 'Synchronized', conflicts: [], ...initial};
  const commands = new Map(), requests = [], executed = [], shown = [], warnings = [], information = [], errors = [];
  let pickResult, storageResult, folderSelection, informationAction, commandFailure, quickPick, decision, poll, cancelledTimer = false;
  const openDialogs = [], workspaceUpdates = [];
  const clipboard = [], terminals = [], progress = [], contextValues = new Map();
  const status = {visible: false, show() { this.visible = true; }, hide() { this.visible = false; }, dispose() {}};
  const context = {subscriptions: []};
  const native = {async request(method, params = {}) {
    requests.push({method, params: plain(params)});
    if (commandFailure && method !== 'documents.getState') throw commandFailure;
    if (method === 'documents.getState') return state;
    if (method === 'documents.pickFile' || method === 'documents.pickFolder') return pickResult || state;
    if (method === 'files.connectAndroidStorage') return storageResult;
    return {accepted: true};
  }};
  const vscode = {
    Uri: {from(value) { return {...value, toString() { return this.scheme + '://' + this.authority + this.path; }}; }}, StatusBarAlignment: {Left: 1}, ProgressLocation: {Notification: 15},
    workspace: {workspaceFolders: hasWorkspace ? [{uri: {scheme, authority, path: folder,
      toString() { return this.scheme + '://' + this.authority + this.path; }}}] : undefined,
      updateWorkspaceFolders(...args) { workspaceUpdates.push(args); return true; }},
    env: {clipboard: {async writeText(value) { clipboard.push(value); }}},
    commands: {
      registerCommand(id, callback) { commands.set(id, callback); return {dispose() { commands.delete(id); }}; },
      async executeCommand(id, ...args) {
        if (id === 'setContext') contextValues.set(args[0], args[1]);
        else executed.push({id, args: plain(args)});
      }
    },
    window: {
      createStatusBarItem() { return status; },
      async withProgress(options, task) { progress.push(plain(options)); return task(); },
      async showTextDocument(uri) { shown.push(plain(uri)); },
      async showWarningMessage(message, ...actions) { warnings.push({message, actions}); return decision; },
      async showInformationMessage(message) { information.push(message); return informationAction; },
      createTerminal(options) {
        const terminal = {options, shown: false, sent: [], show() { this.shown = true; }, sendText(...args) { this.sent.push(args); }};
        terminals.push(terminal); return terminal;
      },
      async showErrorMessage(message) { errors.push(message); },
      async showOpenDialog(options) { openDialogs.push(plain(options)); return folderSelection; },
      async showQuickPick(choices) { return quickPick === undefined ? choices[0] : quickPick; }
    }
  };
  const module = {exports: {}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'extension/documents-ui.js'), 'utf8'), {
    module, exports: module.exports,
    setInterval(callback) { poll = callback; return 1; },
    clearInterval() { cancelledTimer = true; }
  }, {filename: 'documents-ui.js'});
  module.exports.registerDocumentCommands(vscode, context, native, beforeNavigate, {localWindow});
  return {
    commands, requests, executed, shown, warnings, information, errors, status, vscode, clipboard, terminals, progress, contextValues,
    openDialogs, workspaceUpdates,
    setFolderSelection(path) { folderSelection = path ? [vscode.Uri.from({scheme, authority, path})] : undefined; },
    setState(next) { state = {...state, ...next}; },
    setPick(next) { pickResult = next; },
    setStorage(next) { storageResult = next; },
    setInformationAction(next) { informationAction = next; },
    setFailure(next) { commandFailure = next; },
    setDecision(next) { decision = next; },
    setQuickPick(next) { quickPick = next; },
    async poll() { await poll(); await tick(); },
    dispose() { for (const item of context.subscriptions) item.dispose(); return cancelledTimer; }
  };
}

test('registers commands and shows only a matching local shared project, not another project or SSH workspace', async t => {
  const h = harness(); t.after(() => h.dispose()); await tick();
  assert.ok(h.commands.has('vstab.documents.openFolder'));
  assert.ok(h.commands.has('vstab.documents.openFile'));
  assert.ok(h.commands.has('vstab.window.new'));
  assert.equal(h.status.visible, true);
  assert.match(h.status.text, /Shared: Project/);
  h.setState({folderPath: '/tablet/another'}); await h.poll();
  assert.equal(h.status.visible, false);
  h.setState({folderPath: '/tablet/project', local: false, openedFile: '/tablet/project/code.py'}); await h.poll();
  assert.equal(h.status.visible, false);
  assert.equal(h.shown.length, 0);
});

test('Close Window waits for normal editor save confirmation and respects cancellation', async t => {
  let allowed = false;
  let checks = 0;
  const h = harness({}, {beforeNavigate: async () => { checks++; return allowed; }});
  t.after(() => h.dispose()); await tick();
  await h.commands.get('vstab.window.close')();
  assert.equal(checks, 1);
  assert.equal(h.requests.some(request => request.method === 'window.close'), false);
  allowed = true;
  await h.commands.get('vstab.window.close')();
  assert.equal(checks, 2);
  assert.equal(h.requests.filter(request => request.method === 'window.close').length, 1);
});

test('failed editor save confirmation cannot close the Android window', async t => {
  const h = harness({}, {beforeNavigate: async () => { throw new Error('Save failed.'); }});
  t.after(() => h.dispose()); await tick();
  await h.commands.get('vstab.window.close')();
  assert.equal(h.requests.some(request => request.method === 'window.close'), false);
  assert.deepEqual(h.errors, ['Save failed.']);
});

test('opens imported files using normal editor URIs once, without repeatedly stealing editor focus', async t => {
  const h = harness({filePath: '/tablet/project/日本語.py'}); t.after(() => h.dispose()); await tick();
  assert.deepEqual(h.shown, [{scheme: 'vscode-remote', authority: 'remote', path: '/tablet/project/日本語.py'}]);
  await h.poll(); await h.poll();
  assert.equal(h.shown.length, 1);
  h.setPick({local: true, folderPath: '/tablet/project', filePath: '/tablet/project/another.py'});
  await h.commands.get('vstab.documents.openFile')();
  assert.equal(h.shown.at(-1).path, '/tablet/project/another.py');
});

test('Open with and file-picker editor URIs match the resolved workspace file-watcher authority', async t => {
  const file = '/tablet/project/app.js';
  const h = harness({filePath: file}, {authority: 'localhost:35721'});
  t.after(() => h.dispose()); await tick();
  // Actual Android regression: vscode-remote://remote/... read and saved the
  // same bytes, but events for vscode-remote://localhost:35721/... missed it.
  const watcherUri = {scheme: 'vscode-remote', authority: 'localhost:35721', path: file};
  assert.deepEqual(h.shown[0], watcherUri);
  h.setPick({local: true, folderPath: '/tablet/project', filePath: '/tablet/project/other.js'});
  await h.commands.get('vstab.documents.openFile')();
  assert.deepEqual(h.shown.at(-1), {...watcherUri, path: '/tablet/project/other.js'});
});

test('shared-folder navigation and both conflict versions retain the active filesystem authority', async t => {
  const h = harness({conflicts: [{path: 'app.js', recoveryPath: 'app.js.device-conflict-a1b2'}]}, {authority: '127.0.0.2:35721'});
  t.after(() => h.dispose()); await tick();
  h.setPick({local: true, folderPath: '/tablet/shared/工程 with spaces'});
  await h.commands.get('vstab.documents.openFolder')();
  assert.deepEqual(h.executed.at(-1), {id: 'vscode.openFolder', args: [
    {scheme: 'vscode-remote', authority: '127.0.0.2:35721', path: '/tablet/shared/工程 with spaces'}, {forceNewWindow: false}
  ]});
  await h.commands.get('vstab.documents.review')();
  const diff = h.executed.find(call => call.id === 'vscode.diff');
  assert.deepEqual(diff.args.slice(0, 2), [
    {scheme: 'vscode-remote', authority: '127.0.0.2:35721', path: '/tablet/project/app.js'},
    {scheme: 'vscode-remote', authority: '127.0.0.2:35721', path: '/tablet/project/app.js.device-conflict-a1b2'}
  ]);
});

test('an ordinary file workspace keeps its file provider when opening approved documents', async t => {
  const h = harness({filePath: '/tablet/project/plain file.py'}, {scheme: 'file', authority: ''});
  t.after(() => h.dispose()); await tick();
  assert.deepEqual(h.shown, [{scheme: 'file', authority: '', path: '/tablet/project/plain file.py'}]);
  h.setPick({local: true, folderPath: '/tablet/shared project'});
  await h.commands.get('vstab.documents.openFolder')();
  assert.deepEqual(h.executed.at(-1).args[0], {scheme: 'file', authority: '', path: '/tablet/shared project'});
});

test('no-folder and virtual-root navigation use only the configured bootstrap backend fallback', async t => {
  for (const options of [{hasWorkspace: false}, {scheme: 'memfs', authority: 'unrelated-provider'}]) {
    const h = harness({}, options); t.after(() => h.dispose()); await tick();
    h.setPick({local: true, folderPath: '/tablet/approved project'});
    await h.commands.get('vstab.documents.openFolder')();
    assert.deepEqual(h.executed.at(-1).args[0], {scheme: 'vscode-remote', authority: 'remote', path: '/tablet/approved project'});
    assert.equal(h.requests.filter(call => call.method === 'documents.pickFolder').length, 1);
    assert.ok(!h.requests.some(call => call.method === 'documents.openApproved'));
  }
});

test('local folder picker opens the approved project via Code OSS without asking native code to execute a path', async t => {
  const h = harness(); t.after(() => h.dispose()); await tick();
  h.setPick({local: true, folderPath: '/tablet/shared/工程 with spaces'});
  await h.commands.get('vstab.documents.openFolder')();
  assert.deepEqual(h.executed.at(-1), {id: 'vscode.openFolder', args: [
    {scheme: 'vscode-remote', authority: 'remote', path: '/tablet/shared/工程 with spaces'}, {forceNewWindow: false}
  ]});
  assert.ok(h.requests.some(call => call.method === 'documents.pickFolder'));
  assert.ok(!h.requests.some(call => call.method === 'documents.openApproved'));
});

test('remote picker switches through the approved native local workspace and never sends tablet paths to SSH', async t => {
  let guarded = 0;
  const h = harness({local: false}, {beforeNavigate: async () => { guarded++; return true; }});
  t.after(() => h.dispose()); await tick();
  h.setPick({local: false, folderPath: '/data/user/0/app.vstab/files/shared/project', filePath: '/data/user/0/app.vstab/files/shared/project/code.py'});
  await h.commands.get('vstab.documents.openFile')();
  assert.equal(guarded, 1);
  assert.ok(h.requests.some(call => call.method === 'documents.openApproved'));
  assert.deepEqual(h.executed, []);
  assert.deepEqual(h.shown, []);
});

test('cancelled unsaved-work guard retains the SSH workspace after Android picker approval', async t => {
  const h = harness({local: false}, {beforeNavigate: async () => false});
  t.after(() => h.dispose()); await tick();
  h.setPick({local: false, folderPath: '/tablet/imported'});
  await h.commands.get('vstab.documents.openFolder')();
  assert.ok(!h.requests.some(call => call.method === 'documents.openApproved'));
  assert.deepEqual(h.executed, []);
});

test('picker cancellation is quiet but real provider errors remain visible', async t => {
  const h = harness(); t.after(() => h.dispose()); await tick();
  h.setFailure(Object.assign(new Error('Picker cancelled'), {code: 'Cancelled'}));
  await h.commands.get('vstab.documents.openFile')();
  assert.deepEqual(h.errors, []);
  h.setFailure(Object.assign(new Error('Folder permission revoked'), {code: 'NoPermissions'}));
  await h.commands.get('vstab.documents.openFolder')();
  assert.deepEqual(h.errors, ['Folder permission revoked']);
});

test('conflict review compares app/device versions and sends only an explicit decision to the native session', async t => {
  const h = harness({conflicts: [{path: 'src/code.py', recoveryPath: 'src/code.py.device-conflict-a1b2'}]});
  t.after(() => h.dispose()); await tick();
  h.setDecision('Keep device version');
  await h.commands.get('vstab.documents.review')();
  assert.deepEqual(h.executed.at(-1), {id: 'vscode.diff', args: [
    {scheme: 'vscode-remote', authority: 'remote', path: '/tablet/project/src/code.py'},
    {scheme: 'vscode-remote', authority: 'remote', path: '/tablet/project/src/code.py.device-conflict-a1b2'},
    'src/code.py — app / device'
  ]});
  assert.deepEqual(h.requests.at(-1), {method: 'documents.resolve', params: {path: 'src/code.py', keepLocal: false}});
  h.setDecision(undefined);
  const before = h.requests.filter(call => call.method === 'documents.resolve').length;
  await h.commands.get('vstab.documents.review')();
  assert.equal(h.requests.filter(call => call.method === 'documents.resolve').length, before);
});

test('delete conflicts remain resolvable without attempting to diff an invented null recovery path', async t => {
  const h = harness({conflicts: [{path: 'deleted.py', recoveryPath: null}]});
  t.after(() => h.dispose()); await tick();
  h.setDecision('Keep app version');
  await h.commands.get('vstab.documents.review')();
  assert.equal(h.executed.filter(call => call.id === 'vscode.diff').length, 0);
  assert.match(h.information.at(-1), /deleted/);
  assert.deepEqual(h.requests.at(-1), {method: 'documents.resolve', params: {path: 'deleted.py', keepLocal: true}});
});

test('provider warning is deduplicated during repeated polls and timer is disposed', async () => {
  const h = harness({error: 'The device folder could not be read.'}); await tick();
  await h.poll(); await h.poll();
  assert.equal(h.warnings.length, 1);
  assert.match(h.status.text, /Shared save pending/);
  assert.equal(h.dispose(), true);
});

test('shared conflict review cannot diff tablet paths against a remote SSH backend', async t => {
  const h = harness({local: false, conflicts: [{path: 'code.py', recoveryPath: 'code.py.device-conflict-test'}]});
  t.after(() => h.dispose()); await tick();
  await h.commands.get('vstab.documents.review')();
  assert.equal(h.executed.filter(call => call.id === 'vscode.diff').length, 0,
    'A remote workspace must switch to the approved Android folder or explain the restriction before comparing tablet paths.');
});

test('Android storage shows the real mount and only copies or opens a terminal on an explicit action', async t => {
  const h = harness(); t.after(() => h.dispose()); await tick();
  // The UI extension host has no remote authority in local Linux workspaces.
  h.vscode.window.createTerminal = () => { throw new Error('NotSupported'); };
  h.setStorage({granted: true, mounted: true, mountPath: '/mnt/android/shared'});
  await h.commands.get('vstab.files.connectAndroidStorage')();
  assert.equal(h.contextValues.get('vstab.files.localWorkspace'), true);
  assert.deepEqual(h.progress[0], {location: 15, title: 'Connecting Android storage…', cancellable: false});
  assert.match(h.information.at(-1), /\/mnt\/android\/shared\/Download/);
  assert.deepEqual(h.terminals, []); assert.deepEqual(h.clipboard, []);
  assert.deepEqual(h.executed, []);
  h.setInformationAction('Copy path');
  await h.commands.get('vstab.files.connectAndroidStorage')();
  assert.deepEqual(h.clipboard, ['/mnt/android/shared']); assert.deepEqual(h.terminals, []);
  assert.deepEqual(h.executed, []);
  h.setInformationAction('Open in terminal');
  await h.commands.get('vstab.files.connectAndroidStorage')();
  assert.deepEqual(h.executed, [{id: 'workbench.action.terminal.newWithCwd', args: [{cwd: '/mnt/android/shared'}]}]);
  assert.deepEqual(h.errors, []);
});

test('Android storage cancellation and denied or incomplete grants never advertise an available mount', async t => {
  const h = harness(); t.after(() => h.dispose()); await tick();
  h.setFailure(Object.assign(new Error('Cancelled'), {code: 'Cancelled'}));
  await h.commands.get('vstab.files.connectAndroidStorage')();
  assert.deepEqual(h.errors, []);
  h.setFailure(null);
  for (const result of [{granted: false, mountPath: '/mnt/android/shared'}, {granted: true},
      {granted: true, mountPath: '/mnt/android/shared'},
      {granted: true, mounted: false, mountPath: '/mnt/android/shared'},
      {granted: true, mountPath: "/mnt/android/shared'; unwanted-command"}]) {
    h.setStorage(result); h.setInformationAction('Open in terminal');
    await h.commands.get('vstab.files.connectAndroidStorage')();
  }
  assert.ok(!h.information.some(message => message.includes('is available at')));
  assert.match(h.information.at(-1), /retry/);
  assert.ok(!h.information.some(message => /restart/i.test(message)));
  assert.deepEqual(h.terminals, []); assert.deepEqual(h.clipboard, []);
  assert.deepEqual(h.executed, []);
});

test('Android storage stays hidden and cannot invoke permissions from SSH or an unknown window', async t => {
  for (const [initial, options] of [[{local: false}, {}], [{local: true}, {localWindow: false}]]) {
    const h = harness(initial, options); t.after(() => h.dispose()); await tick();
    await h.commands.get('vstab.files.connectAndroidStorage')();
    assert.equal(h.contextValues.get('vstab.files.localWorkspace'), false);
    assert.ok(!h.requests.some(call => call.method === 'files.connectAndroidStorage'));
    assert.deepEqual(h.terminals, []);
  }
  const h = harness(); t.after(() => h.dispose()); await tick();
  h.setStorage({granted: true, mounted: true, mountPath: '/mnt/android/shared'});
  h.vscode.window.showInformationMessage = async () => { h.setState({local: false}); return 'Open in terminal'; };
  await h.commands.get('vstab.files.connectAndroidStorage')();
  assert.deepEqual(h.terminals, [], 'Changing to SSH while the message is open cannot run a tablet path remotely.');
  assert.deepEqual(h.executed, []);
});

test('Android storage is discoverable only through supported local Command Palette and Explorer menu contributions', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'extension/package.json'), 'utf8'));
  const id = 'vstab.files.connectAndroidStorage';
  assert.equal(manifest.contributes.commands.find(item => item.command === id).enablement, 'vstab.files.localWorkspace');
  for (const menu of ['commandPalette', 'explorer/context']) {
    assert.equal(manifest.contributes.menus[menu].find(item => item.command === id).when, 'vstab.files.localWorkspace');
  }
  assert.equal(manifest.contributes.menus['menubar/file'], undefined);
});

test('Add from Android filesystem connects the real mount and opens the selected folder through ordinary navigation', async t => {
  const h = harness({}, {authority: 'localhost:1234'}); t.after(() => h.dispose()); await tick();
  h.setStorage({granted: true, mounted: true, mountPath: '/mnt/android/shared'});
  h.setFolderSelection('/mnt/android/shared/Documents/Project');
  await h.commands.get('vstab.files.addAndroidFolder')();
  assert.deepEqual(h.openDialogs[0], {title: 'Add from Android filesystem', openLabel: 'Open folder',
    canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
    defaultUri: {scheme: 'vscode-remote', authority: 'localhost:1234', path: '/mnt/android/shared/'}});
  assert.equal(h.workspaceUpdates.length, 0);
  assert.deepEqual(h.executed.find(item => item.id === 'vscode.openFolder'), {id: 'vscode.openFolder',
    args: [{scheme: 'vscode-remote', authority: 'localhost:1234', path: '/mnt/android/shared/Documents/Project'}, {forceNewWindow: false}]});
});

test('Android folder cancellation, duplicate folder, denied mount and SSH never change workspace folders', async t => {
  const h = harness({}, {folder: '/mnt/android/shared/Download'}); t.after(() => h.dispose()); await tick();
  h.setStorage({granted: true, mounted: true, mountPath: '/mnt/android/shared'});
  await h.commands.get('vstab.files.addAndroidFolder')();
  assert.equal(h.workspaceUpdates.length, 0);
  h.setFolderSelection('/mnt/android/shared/Download');
  await h.commands.get('vstab.files.addAndroidFolder')();
  assert.equal(h.workspaceUpdates.length, 0);
  h.setStorage({granted: false});
  await h.commands.get('vstab.files.addAndroidFolder')();
  assert.equal(h.openDialogs.length, 2);
  const remote = harness({local: false}, {localWindow: false}); t.after(() => remote.dispose()); await tick();
  await remote.commands.get('vstab.files.addAndroidFolder')();
  assert.equal(remote.requests.some(item => item.method === 'files.connectAndroidStorage'), false);
  assert.equal(remote.openDialogs.length, 0);
});

test('Android folder action appears in both Explorer folder context and sidebar overflow menus', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'extension/package.json')));
  for (const location of ['explorer/context', 'view/title']) {
    assert.ok(manifest.contributes.menus[location].some(item => item.command === 'vstab.files.addAndroidFolder'
      && item.when.includes('vstab.files.localWorkspace')));
  }
});

test('opening an Android folder respects unsaved-editor cancellation', async t => {
  const h = harness({}, {beforeNavigate: async () => false}); t.after(() => h.dispose()); await tick();
  h.setStorage({granted: true, mounted: true, mountPath: '/mnt/android/shared'});
  h.setFolderSelection('/mnt/android/shared/Documents');
  await h.commands.get('vstab.files.addAndroidFolder')();
  assert.equal(h.executed.some(item => item.id === 'vscode.openFolder'), false);
});
