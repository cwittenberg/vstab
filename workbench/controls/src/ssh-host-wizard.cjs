'use strict';

const title = 'Add SSH Host';
const back = Symbol('back');
const cancelled = Symbol('cancelled');
const normalizeHost = value => {
  const host = value.trim();
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
};
const validateHost = value => {
  const host = normalizeHost(value);
  return host.length > 0 && host.length <= 255 && /^[A-Za-z0-9_.:%-]+$/.test(host) && !host.startsWith('-')
    ? undefined : 'Enter a hostname or IP address, for example example.org or 192.168.1.10.';
};
const validateUser = value => value.trim() && !/[\s/@\\\x00-\x1f\x7f]/.test(value.trim())
  ? undefined : 'Enter the username on the SSH server.';
const validatePort = value => /^\d+$/.test(value.trim()) && Number(value.trim()) >= 1 && Number(value.trim()) <= 65535
  ? undefined : 'Enter a port between 1 and 65535.';
const quote = value => '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

// Use the workbench's own inputs so keyboard focus, Escape and accessibility
// behave like other VS Code actions. Keep previous values when navigating back.
function showStep(vscode, options) {
  const input = options.items ? vscode.window.createQuickPick() : vscode.window.createInputBox();
  input.title = title;
  input.step = options.step;
  input.totalSteps = 4;
  input.ignoreFocusOut = true;
  input.buttons = options.step > 1 ? [vscode.QuickInputButtons.Back] : [];
  if (options.items) {
    input.placeholder = options.prompt;
    input.items = options.items;
    input.activeItems = options.items.filter(item => item.value === options.value);
    if (!input.activeItems.length) input.activeItems = [options.items[0]];
  } else {
    input.prompt = options.prompt;
    input.placeholder = options.placeholder;
    input.value = options.value;
    input.valueSelection = [0, input.value.length];
  }
  return new Promise(resolve => {
    let done = false;
    const subscriptions = [];
    const finish = value => {
      if (done) return;
      done = true;
      for (const subscription of subscriptions) subscription.dispose();
      input.hide();
      input.dispose();
      resolve(value);
    };
    subscriptions.push(input.onDidAccept(() => {
      const value = options.items ? input.selectedItems[0]?.value : input.value.trim();
      if (value === undefined) return;
      if (options.validate) {
        input.validationMessage = options.validate(value);
        if (input.validationMessage) return;
      }
      finish(value);
    }));
    subscriptions.push(input.onDidHide(() => finish(cancelled)));
    subscriptions.push(input.onDidTriggerButton(button => {
      if (button === vscode.QuickInputButtons.Back) finish(back);
    }));
    if (options.validate) subscriptions.push(input.onDidChangeValue(value => {
      input.validationMessage = options.validate(value);
    }));
    input.show();
  });
}

async function collectSshHost(vscode, native) {
  const values = {host: '', user: '', port: '22', authentication: 'key'};
  const fields = [
    {name: 'host', prompt: 'Hostname or IP address', placeholder: 'example.org', validate: validateHost},
    {name: 'user', prompt: 'Username on the SSH server', placeholder: 'developer', validate: validateUser},
    {name: 'port', prompt: 'SSH port', placeholder: '22', validate: validatePort},
    {name: 'authentication', prompt: 'How do you want to sign in?', items: [
      {label: 'Choose private key from Android…', description: 'Browse files on this device',
        detail: 'A private copy will also be available to SSH in local Linux.', value: 'key'},
      {label: 'Password', description: 'Enter your password when connecting', value: 'password'}
    ]}
  ];
  let step = 0;
  while (step < fields.length) {
    const field = fields[step];
    const value = await showStep(vscode, {...field, step: step + 1, value: values[field.name]});
    if (value === cancelled) return;
    if (value === back) { step = Math.max(0, step - 1); continue; }
    values[field.name] = value;
    step++;
  }
  let identityFile;
  if (values.authentication === 'key') {
    try {
      const selected = await native.request('ssh.pickKey');
      identityFile = selected?.identityFile;
      if (typeof identityFile !== 'string' || !/^~\/\.ssh\/keys\/[A-Za-z0-9-]+\.key$/.test(identityFile))
        throw new Error('The selected SSH key was not imported. Choose the key again.');
    } catch (error) {
      if (error.code === 'Cancelled') return;
      throw error;
    }
  }
  const args = ['ssh', '-p', String(Number(values.port)), '-l', quote(values.user)];
  if (identityFile) args.push('-i', quote(identityFile), '-o', 'IdentitiesOnly=yes');
  if (values.authentication === 'password') args.push('-o', 'PreferredAuthentications=password');
  args.push(quote(normalizeHost(values.host)));
  return {command: args.join(' ')};
}

module.exports = {collectSshHost, validateHost, validateUser, validatePort};
