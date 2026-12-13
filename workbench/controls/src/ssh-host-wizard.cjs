'use strict';

// Keep the complete connection form in one native Android surface. Android
// owns focus, physical/IME keys and the file picker; credentials stay native.
async function collectSshHost(_vscode, native) {
  try {
    return await native.request('ssh.showAddHost');
  } catch (error) {
    if (error.code !== 'Cancelled') throw error;
  }
}

module.exports = {collectSshHost};
