'use strict';

function registerDocumentCommands(vscode, context, native, beforeNavigate = async () => true, {localWindow = false} = {}) {
  const storageContext = 'vstab.files.localWorkspace';
  const localWorkspace = state => localWindow && state?.local === true;
  const setStorageContext = state => vscode.commands.executeCommand('setContext', storageContext, localWorkspace(state));
  void setStorageContext(null);
  const remoteUri = path => {
    // File changes are matched by full URI identity. The resolved workbench can
    // use localhost:port even though its bootstrap resolver is named "remote".
    // Opening the same bytes through another authority misses those change events.
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    const filesystem = root?.scheme === 'vscode-remote' || root?.scheme === 'file' ? root : null;
    return vscode.Uri.from({scheme: filesystem?.scheme || 'vscode-remote',
      authority: filesystem?.authority ?? 'remote', path});
  };
  const guarded = callback => async (...args) => {
    try { return await callback(...args); }
    catch (error) { if (error.code !== 'Cancelled') await vscode.window.showErrorMessage(error.message); }
  };
  const register = (name, action) => context.subscriptions.push(vscode.commands.registerCommand(name, guarded(action)));
  async function connectStorage() {
    if (!localWorkspace(await native.request('documents.getState'))) return;
    const result = await vscode.window.withProgress({location: vscode.ProgressLocation.Notification,
      title: 'Connecting Android storage…', cancellable: false}, () => native.request('files.connectAndroidStorage'));
    if (result?.granted !== true) return;
    const mountPath = '/mnt/android/shared';
    if (result.mountPath !== mountPath || result.mounted !== true) {
      await vscode.window.showInformationMessage('Android storage is not ready yet. Run Connect Android storage again to retry.');
      return;
    }
    return mountPath;
  }
  register('vstab.files.addAndroidFolder', async () => {
    const mountPath = await connectStorage();
    if (!mountPath) return;
    const folders = await vscode.window.showOpenDialog({title: 'Add from Android filesystem',
      openLabel: 'Open folder', canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
      defaultUri: remoteUri(mountPath + '/')});
    if (!folders?.length || !localWorkspace(await native.request('documents.getState'))) return;
    const folder = folders[0];
    const current = vscode.workspace.workspaceFolders || [];
    if (current.some(item => item.uri.toString() === folder.toString())) return;
    // The local core exposes file: URIs while retaining a remote authority;
    // its generic add-root path filters those URIs out without an error.
    // Ordinary folder navigation also persists this Android folder natively.
    if (await beforeNavigate()) await vscode.commands.executeCommand('vscode.openFolder', folder, {forceNewWindow: false});
  });
  register('vstab.files.connectAndroidStorage', async () => {
    const mountPath = await connectStorage();
    if (!mountPath) return;
    const action = await vscode.window.showInformationMessage(
      'Android storage is available at ' + mountPath + '. Downloads: ' + mountPath + '/Download.',
      'Copy path', 'Open in terminal');
    if (action === 'Copy path') await vscode.env.clipboard.writeText(mountPath);
    else if (action === 'Open in terminal' && localWorkspace(await native.request('documents.getState'))) {
      await vscode.commands.executeCommand('workbench.action.terminal.newWithCwd', {cwd: mountPath});
    }
  });
  for (const [command, method] of [['vstab.documents.openFolder', 'documents.pickFolder'], ['vstab.documents.openFile', 'documents.pickFile']]) {
    register(command, async () => {
      const state = await native.request(method);
      if (!state.folderPath) return;
      if (!state.local) {
        if (await beforeNavigate()) await native.request('documents.openApproved');
        return;
      }
      const root = vscode.workspace.workspaceFolders?.[0]?.uri;
      if (root?.path === state.folderPath && state.filePath) await vscode.window.showTextDocument(remoteUri(state.filePath));
      else await vscode.commands.executeCommand('vscode.openFolder', remoteUri(state.folderPath), {forceNewWindow: false});
    });
  }
  register('vstab.window.new', () => native.request('window.new'));
  register('vstab.window.close', async () => {
    if (await beforeNavigate()) await native.request('window.close');
  });
  register('vstab.documents.sync', () => native.request('documents.sync'));
  register('vstab.documents.review', async () => {
    const state = await native.request('documents.getState');
    if (!state.local || state.folderPath !== vscode.workspace.workspaceFolders?.[0]?.uri.path) {
      if (!state.folderPath) { await vscode.window.showInformationMessage('Open a shared file or folder first.'); return; }
      const action = await vscode.window.showInformationMessage('Open the shared project on Android to review its files.', 'Open shared project');
      if (action && await beforeNavigate()) await native.request('documents.openApproved');
      return;
    }
    if (state.error) await vscode.window.showWarningMessage(state.error);
    const choices = (state.conflicts || []).map(conflict => ({label: conflict.path, conflict}));
    if (!choices.length) { await vscode.window.showInformationMessage(state.message || 'No shared-file conflicts.'); return; }
    const chosen = await vscode.window.showQuickPick(choices, {title: 'Shared-file conflicts', placeHolder: 'Choose a file to compare'});
    if (!chosen) return;
    if (chosen.conflict.recoveryPath) await vscode.commands.executeCommand('vscode.diff', remoteUri(state.folderPath + '/' + chosen.conflict.path),
      remoteUri(state.folderPath + '/' + chosen.conflict.recoveryPath), chosen.label + ' — app / device');
    else await vscode.window.showInformationMessage('One side deleted this file. Choose which version to keep, or cancel to leave both sides unchanged.');
    const decision = await vscode.window.showWarningMessage('Resolve ' + chosen.label + '? Both versions are retained until you choose.',
      'Keep app version', 'Keep device version');
    if (decision) await native.request('documents.resolve', {path: chosen.conflict.path, keepLocal: decision === 'Keep app version'});
  });
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 35);
  status.command = 'vstab.documents.review';
  context.subscriptions.push(status);
  let lastAlert = '', lastOpened = '', checking = false;
  async function check() {
    if (checking) return;
    checking = true;
    try {
      const state = await native.request('documents.getState');
      await setStorageContext(state);
      const folder = vscode.workspace.workspaceFolders?.[0]?.uri.path;
      if (!state.local || folder !== state.folderPath) { status.hide(); return; }
      const conflicts = state.conflicts?.length || 0;
      status.text = conflicts ? '$(warning) Shared conflicts: ' + conflicts : state.error ? '$(warning) Shared save pending' : '$(sync) Shared: ' + state.name;
      status.tooltip = state.error || state.message; status.show();
      if (state.error && state.error !== lastAlert) {
        lastAlert = state.error;
        void vscode.window.showWarningMessage(state.error, 'Review shared files').then(action => {
          if (action) void vscode.commands.executeCommand('vstab.documents.review');
        });
      }
      const file = state.openedFile || state.filePath;
      if (file && lastOpened !== file) { lastOpened = file; await vscode.window.showTextDocument(remoteUri(file)); }
    } catch { /* Initial activation can precede the native handshake. */ }
    finally { checking = false; }
  }
  const timer = setInterval(check, 3000);
  context.subscriptions.push({dispose() { clearInterval(timer); }});
  void check();
}
exports.registerDocumentCommands = registerDocumentCommands;
