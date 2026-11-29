# Shared Linux runtime

The Android app hosts one real Linux development environment through bundled QEMU or an existing Termux installation. The guest uses a paired Linux editor backend and normal Linux processes. Public extensions install their own publisher packages and engines; the runtime has no extension-specific execution adapters.

Run these commands from the repository root. Prerequisites are Docker with permission to run both `linux/amd64` and `linux/arm64` containers, Python 3.11+, Node, XZ, curl, GnuPG, ELF/binutils tools, Android SDK platform 36/build-tools 36.0.0/NDK 28.2.13676358 and JDK 17+. On an x86 build host, ARM64 rootfs assembly needs an AArch64 userspace binfmt interpreter; kernel compilation uses its own cross compiler container.

Prepare the pinned editor source and dependencies as described in [the workbench build instructions](../workbench/local/README.md). The normal build pairs that source-built local client with its matching V5 guest; external SSH keeps the published client.

```sh
python3 scripts/build-android-qemu.py

for abi in x86_64 arm64-v8a; do
  python3 linux-runtime/guest/build-kernel.py --arch "$abi"
  python3 scripts/build-linux-guest.py --arch "$abi" \
    --kernel-dir ".local/linux-runtime/guest/kernel-$abi" \
    --server-cache "$PWD/.local/downloads" \
    --files-source linux-runtime/files/vstab-android-files.c \
    --assets-output .local/linux-runtime/guest/base-assets
done
python3 linux-runtime/guest/validate-debian-snapshot.py

VSTAB_CORE_SOURCE="$PWD/.local/upstream-vscode-local-build"
VSTAB_CORE_OUT="$VSTAB_CORE_SOURCE/out-vscode-reh-web-min"
VSTAB_CORE_PROVENANCE="$VSTAB_CORE_SOURCE/out-vscode-reh-web-min-provenance.json"
node scripts/build-linux-workbench.mjs \
  --source "$VSTAB_CORE_SOURCE" \
  --downstream "$PWD/.local/code-server-local-host-source" \
  --archive .local/linux-runtime/guest/x86_64/inputs/code-server.tar.gz \
  --platform-patch "$PWD/workbench/local/local-process-host.patch"

docker build -f linux-runtime/guest/FilesTools.Dockerfile \
  -t vstab-linux-files-tools:local linux-runtime/guest
for abi in x86_64 arm64-v8a; do
  python3 scripts/update-linux-guest-core.py --arch "$abi" \
    --base-assets .local/linux-runtime/guest/base-assets \
    --core-out "$VSTAB_CORE_OUT" --core-provenance "$VSTAB_CORE_PROVENANCE" \
    --server-cache "$PWD/.local/downloads" --exclude-source-maps \
    --assets-output .local/linux-runtime/guest/v5-assets
done

python3 scripts/package-workbench.py --shared-linux-assets \
  --archive .local/linux-runtime/guest/x86_64/inputs/code-server.tar.gz \
  --arm64-archive .local/linux-runtime/guest/arm64-v8a/inputs/code-server.tar.gz \
  --output .local/workbench-linux-assets
python3 scripts/package-local-workbench.py \
  --legacy-assets .local/workbench-linux-assets \
  --core-out "$VSTAB_CORE_OUT" --core-provenance "$VSTAB_CORE_PROVENANCE" \
  --output .local/workbench-local-process-assets

python3 scripts/package-linux-platform-update.py \
  --core-out "$VSTAB_CORE_OUT" --core-provenance "$VSTAB_CORE_PROVENANCE" \
  --base-manifest .local/linux-runtime/guest/base-assets/linux-runtime/guest-manifest.json \
  --output .local/linux-runtime/platform-update-assets
```

The platform archive uses `platform-update.bin` in Android assets so AAPT preserves its compressed bytes. The verified bootstrap exposes it as `platform-update.tar.gz` inside Linux.

The QEMU builder uses the checked-in signed-package lock. `--resolve-lock` deliberately updates that lock and is not needed for a normal rebuild. Guest builds use the container, Linux source, editor archive and signed official Debian snapshot pins in `release/linux-guest.lock.json`. The snapshot checker verifies the recorded downloaded package hashes against authenticated indexes for both architectures. Guest package updates remain available through normal Debian sources. Inputs are pinned; filesystem creation timestamps/UUIDs are regenerated, so rebuilt disks are identified by their own generated manifest hashes rather than assumed bit-identical.

Freeze the host and guest assets into one directory, then build a single-ABI debug APK:

```sh
mkdir -p .local/linux-apk-assets
cp -a .local/linux-runtime/assets/. .local/linux-apk-assets/
cp -a .local/linux-runtime/guest/v5-assets/. .local/linux-apk-assets/
cp -a .local/linux-runtime/platform-update-assets/. .local/linux-apk-assets/

export VSTAB_LINUX_ASSETS="$PWD/.local/linux-apk-assets"
export VSTAB_WORKBENCH_ASSETS="$PWD/.local/workbench-local-process-assets"
export VSTAB_RUNTIME_ABI=x86_64
tools/build-android.sh assembleDebug
```

Set `ANDROID_HOME` and `JAVA_HOME` before building; use `arm64-v8a` for an ARM64 APK. `VSTAB_LINUX_ASSETS` overrides both host and guest asset roots, so its directory must contain both manifests. The default frontend cache is `.local/workbench-local-process-assets`: it contains the source-built local frontend and the published SSH frontend. Shared assets are bound to each frontend's manifest; Android verifies backend bytes before use. The debug APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`.

For signed bundles and APKs, follow [the Android release instructions](../android/README.md). Every release requires genuine native symbols matching the packaged QEMU executable. Provide its unstripped build through `VSTAB_LINUX_SYMBOLS`; missing or mismatched symbols fail the release build. Native symbols and the R8 mapping are embedded in the Play bundle and exported separately by the release script.

Host-only checks:

```sh
node --test linux-runtime/guest/stop-request.test.cjs \
  linux-runtime/guest/build-metadata.test.cjs linux-runtime/guest/open-uri.test.cjs \
  linux-runtime/guest/platform-update.test.cjs
python3 linux-runtime/guest/prove-boot.py --arch x86_64 --prove-stop-request

docker build -f linux-runtime/guest/Proof.Dockerfile \
  -t vstab-linux-guest-proof:local linux-runtime/guest
python3 linux-runtime/guest/prove-boot.py --arch arm64-v8a \
  --qemu-container vstab-linux-guest-proof:local --prove-stop-request
```

Images currently use a persistent whole-root ext4 disk. The build/API/data metadata and installed kernel must stay pinned to that disk; a shipped update must never silently replace it or relabel it as the new build. Separate `/home` storage and OS/kernel migrations are deferred. Compatible first-party editor components update through the APK-owned boot stage described below. Android raw-folder/SAF permissions still apply to files exposed through the broker. Host QEMU checks do not prove Android provider behavior, physical ARM64 performance, Termux installation/reconnect or authenticated third-party service operation.

The compressed seed remains 2 GiB; advertised sparse capacity is 8 GiB. Hosts enlarge only stopped disks whose installed metadata advertises `diskGrowth`; the guest then uses ordinary ext4 online growth before starting the backend. `--prove-disk-growth` checks that growth preserves an existing user file. Logical sparse capacity does not preallocate the entire image on Android storage.

For later editor-core updates, retain the frozen predecessor assets and repeat the source-build, V5-overlay and local-frontend packaging steps above with new output directories. Supply that predecessor as `--base-assets`; never use an installed mutable disk as a seed. All runtime bundles, workers and NLS files must come from the same completed source build. The offline updater requires privileged Docker loop mounts and does not rebuild the kernel or download Debian packages.

The updater verifies the entire core inventory, preserves the seed's owners/modes/hardlinks, replaces only platform-owned editor files, and checks that Node, Git, OpenSSH and the Android file client stayed unchanged. `editorCoreSha256` binds the runtime-file inventory; it appears in guest build metadata, the asset manifest and the readiness report. Pair the new guest with the matching frontend manifest. Kernel and original server archive pins remain recorded alongside the core source provenance.

The seed command creates a new immutable image and never opens an installed mutable disk. Existing environments receive a separately packaged, hash-verified editor payload through a read-only boot share. The stage runs before the guest's ordinary init, validates its OS/kernel/API/data compatibility, stages the full paired editor core and first-party supervisor, and journals atomic activation with the old core retained for rollback. `/home`, publisher extension packages, Node, Git, OpenSSH and the kernel are excluded from its write targets. Interrupted activation resumes or rolls back; an identical failed payload is not retried automatically.

The installed OS/disk pins remain unchanged. The updated guest derives a new component identity from its actual predecessor and reports its core hash at readiness; Android independently verifies the installed files and identity before showing the matching frontend. This also repairs an older editor that cannot reach readiness, without loosening SSH host-key checks or replacing the disk. Replacing an installed whole-root disk with a new seed would discard user data and is not an update path.

See [guest](guest/README.md), [host](host/README.md) and [files](files/README.md) for their interfaces and focused checks.
