#!/bin/bash
# Restore a frozen base without booting it, then replace only platform-owned core.
set -euo pipefail
mkdir -p /base-mount
mount -o loop,ro,noload /inputs/base.ext4 /base-mount
trap 'umount /base-mount' EXIT
if [ "${VSTAB_REUSE_PREPARED_ROOT:-0}" != 1 ]; then
  rm -rf /out/rootfs
  mkdir -p /out/rootfs
  cp -a /base-mount/. /out/rootfs/
fi

target=/out/rootfs/opt/code-server/lib/vscode/out
original=/base-mount/opt/code-server/lib/vscode/out
test -s "$original/server-main.js"
rm -rf "$target"
mkdir -p "$target"
cp -a /core-out/. "$target/"
chown -R --reference="$original" "$target"
find "$target" -type d -exec chmod 755 '{}' +
while IFS= read -r -d '' file; do
  prior="$original/${file#"$target/"}"
  if [ -f "$prior" ] && [ ! -L "$prior" ]; then
    cp --attributes-only --preserve=all -- "$prior" "$file"
  else
    chmod 644 "$file"
  fi
done < <(find "$target" -type f -print0)

: > /out/preserved-platform-binaries.sha256
for relative in opt/code-server/lib/node usr/bin/git usr/bin/ssh usr/sbin/sshd usr/local/bin/vstab-android-files; do
  cmp -- "/base-mount/$relative" "/out/rootfs/$relative"
  digest=$(sha256sum "/out/rootfs/$relative" | cut -d ' ' -f1)
  printf '%s  /%s\n' "$digest" "$relative" >> /out/preserved-platform-binaries.sha256
done

install -m 644 /inputs/core-overlay.json /out/rootfs/usr/local/share/vstab/core-overlay.json
install -m 644 /guest-src/supervisor.cjs /out/rootfs/usr/local/lib/vstab/supervisor.cjs
/build-node /guest-src/build-metadata.cjs /out/rootfs /out /inputs/code-server.tar.gz
/build-node /guest-src/deduplicate.cjs /out/rootfs/opt/code-server > /out/deduplication.json

# A fresh filesystem omits removed core bytes from its free blocks.
rm -f /out/rootfs.ext4
truncate -s "${VSTAB_DISK_MIB:-2048}M" /out/rootfs.ext4
mkfs.ext4 -q -F -L vstab-linux -d /out/rootfs /out/rootfs.ext4
chown "$VSTAB_OUTPUT_UID:$VSTAB_OUTPUT_GID" /out/rootfs.ext4
