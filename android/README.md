# VStab on Android

Android 10+.

## Install

```sh
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

## Signed release

Prepare the Linux runtime and workbench assets first, following [the build instructions](../linux-runtime/README.md).
Set `ANDROID_HOME` and `JAVA_HOME`, then run:

```sh
python3 tools/build-android-release.py
```

The script builds and verifies a signed Play bundle and APK, runs release lint,
and writes `dist/vstab-0.2.8-27-arm64-v8a.aab`,
`dist/vstab-0.2.8-27-arm64-v8a.apk` and checksums.
Upload the `.aab` to Google Play; use the `.apk` for direct installation.
Building does not publish the app.

Every release requires genuine matching native symbols. Missing or mismatched
symbols fail both bundle and APK release builds. Signed bundles embed the native
symbols and R8 mapping; the release script also exports
`.native-debug-symbols.zip`, `.mapping.txt` and a `.native-symbol-coverage.json`
report. Native symbol coverage cannot be disabled for a release.
The Gradle report is `android/app/build/reports/native-symbols-release.json`.

Signing defaults to the owner-only configuration at
`~/.local/state/vstab/android-publishing/signing.json`. Override its path with
`VSTAB_SIGNING_CONFIG`. The JSON must identify `package` as `com.vstab` and contain
`alias`, an absolute `keystore` path, and an absolute `passwordFile` path.
Protect all three files with mode `600`; retain a secure backup of the upload key.
Alternatively, supply all four variables: `ANDROID_KEYSTORE`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD`.
Passwords are passed through the process environment, never command arguments.

Use `VSTAB_VERSION_CODE` and `VSTAB_VERSION_NAME` to override the default version
when releasing an update. The version code must exceed every prior Play upload.
The default ABI is `arm64-v8a`; use `VSTAB_RUNTIME_ABI=x86_64` for an x86_64 build.
Output filenames include the selected ABI.
Release builds require signing; debug builds keep their normal debug key.

The application ID registered in Google Play is `com.vstab`. Java sources and
generated classes retain the `app.vstab` namespace; the launcher component is
`com.vstab/app.vstab.MainActivity`.

## Local development

- Open the app to start the built-in Linux environment.
- If Termux is installed, first use offers a choice between built-in Linux and Termux.
- Use the terminal for Node.js, Bash, Git and npm.
- Use **vstab: Open Shared Folder...** for an Android folder, or **Open with → VStab** for a file.
- Editing and installed local tools work offline. Downloads and cloud services need a connection.

The editor keeps its status bar visible and hides Android's bottom navigation
strip to leave more room for your work. Swipe from the edge to reveal system navigation.
VS Code uses your hardware keyboard; focusing its text fields does not open the
onscreen keyboard or its navigation strip.

### Android files in the local terminal

Run **vstab: Connect Android storage…** from the Command Palette and allow file
access in Android's permission screen. Then use:

```sh
cd /mnt/android/shared/Download
ls
```

The shared drive is `/mnt/android/shared`; Linux's own home is still `$HOME`.
This mount belongs to the local Linux environment, not to a remote SSH host.
Cancelling or denying access leaves the existing workspace usable. Other apps'
private Android storage is not exposed. Picked files and folders remain available
through **Open Android File…** and **Open Shared Folder…** without broad access.

This optional feature declares `MANAGE_EXTERNAL_STORAGE`. A Play release needs
the corresponding [permissions declaration and approval](https://support.google.com/googleplay/android-developer/answer/10467955).

The local environment is Debian 13. Its terminal runs as `dev`; use `sudo`
to manage Linux packages:

```sh
sudo apt update
sudo apt upgrade
sudo apt install <package>
```

Replace `<package>` with a package name, for example `hello`.

## Workbench zoom

Use **Ctrl++** (or **Ctrl+=**) and **Ctrl+-** to resize the whole editor,
including menus, sidebar and terminal. The same actions are available under
**View → Appearance → Zoom In / Zoom Out / Reset Zoom**. The size is remembered
across restarts and shared by local and SSH workspaces. **Ctrl+Numpad0** resets
zoom; **Ctrl+0** keeps its normal sidebar-focus action.

Use the menu if your Android device reserves a keyboard shortcut.

## Remote SSH

Use Remote SSH for projects on another computer or server.

While Linux starts, choose **Connect to saved SSH host…** to select an existing
SSH configuration and connect immediately. Encrypted keys ask for their
passphrase for that connection. Passwords and passphrases are never saved.

1. Open **Remote Explorer → Add New SSH Host...**.
2. Enter the hostname, username and port. Choose **Private key → Choose private key…** to pick a file through Android Files, or select **Password**.
3. Choose **Add Host**, connect and check the server fingerprint.
4. Use **File → Open Folder...** to select the remote project.

The form shows the selected **IdentityFile**. Enter moves between fields and submits from the key field; Escape cancels. Escape never closes Linux.

Disconnect to return to local work. Closing the last VStab window stops Linux; pressing Home keeps it running in the background.

Returning after screen-off or switching apps checks and restores interrupted
connections. Reconnecting to the current SSH host keeps your open editor and
unsaved changes.

## Remote web previews

1. Start your web server in the SSH workspace, for example on port `3000`.
2. Open **Ports** in the bottom panel and choose **Add Port**.
3. Enter `3000`, then choose **Open in Browser** on that row.

The page opens in your Android browser through a local SSH tunnel. The **Forwarded Address** shows the actual Android address; if the preferred port is busy, VStab uses a free port. Use **Stop Forwarding** to close it. Forwarded ports remain available while you use the browser and close when SSH disconnects or the workspace window closes.
