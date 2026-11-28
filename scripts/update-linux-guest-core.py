#!/usr/bin/env python3
"""Build a new immutable guest from a frozen seed and a verified first-party core."""
import argparse
import fcntl
import hashlib
import json
import lzma
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / '.local/linux-runtime/guest'
REQUIRED = {'server-main.js', 'server-cli.js', 'bootstrap-fork.js', 'nls.messages.js',
            'nls.messages.json', 'vs/code/browser/workbench/workbench.js',
            'vs/workbench/api/node/extensionHostProcess.js',
            'vs/workbench/api/worker/extensionHostWorkerMain.js'}


def sha(filename):
    with filename.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def core_inventory(directory, provenance, exclude_maps):
    if provenance.get('capabilities', {}).get('localProcessHost') is not True:
        raise RuntimeError('The completed core build has not advertised local process hosting')
    recorded = provenance.get('files', {})
    files = {}
    for file in sorted(directory.rglob('*')):
        if file.is_symlink():
            raise RuntimeError('The core output must contain materialized regular files, not symlinks')
        if not file.is_file():
            continue
        relative = file.relative_to(directory).as_posix()
        if exclude_maps and relative.endswith('.map'):
            continue
        if relative not in recorded:
            raise RuntimeError('A core output file is absent from its build provenance: ' + relative)
        info = {'sha256': sha(file), 'bytes': file.stat().st_size}
        if any(recorded[relative].get(key) != value for key, value in info.items()):
            raise RuntimeError('The core output changed after its build was recorded: ' + relative)
        files[relative] = info
    if not REQUIRED.issubset(files):
        raise RuntimeError('The full paired browser/server core is incomplete: ' + ', '.join(sorted(REQUIRED - files.keys())))
    missing = [name for name in recorded if not (exclude_maps and name.endswith('.map')) and name not in files]
    if missing:
        raise RuntimeError('The completed core output is missing recorded files: ' + ', '.join(missing[:5]))
    digest = hashlib.sha256()
    for relative in sorted(files, key=lambda name: name.encode('utf-16-be')):
        if recorded[relative].get('runtime') is True:
            digest.update(f'{relative}\t{files[relative]["sha256"]}\t{files[relative]["bytes"]}\n'.encode())
    if digest.hexdigest() != provenance.get('editorCoreSha256'):
        raise RuntimeError('The canonical runtime output inventory differs from its editor core identity')
    return files


def unpack_seed(source, destination, expected_bytes, expected_sha256):
    temporary = destination.with_suffix('.partial')
    digest = hashlib.sha256()
    with lzma.open(source, 'rb') as compressed, temporary.open('wb') as target:
        while data := compressed.read(4 * 1024 * 1024):
            digest.update(data)
            if data.strip(b'\0'):
                target.write(data)
            else:
                target.seek(len(data), os.SEEK_CUR)
        length = target.tell()
        target.truncate(length)
    if length != expected_bytes or digest.hexdigest() != expected_sha256:
        temporary.unlink()
        raise RuntimeError('The frozen seed did not match its immutable manifest')
    temporary.replace(destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--arch', required=True, choices=['x86_64', 'arm64-v8a'])
    parser.add_argument('--base-assets', type=Path, default=OUT / 'v4-assets')
    parser.add_argument('--core-out', type=Path, required=True)
    parser.add_argument('--core-provenance', type=Path, required=True)
    parser.add_argument('--assets-output', type=Path, default=OUT / 'v5-assets')
    parser.add_argument('--tools-image', default='vstab-linux-files-tools:local')
    parser.add_argument('--server-cache', type=Path, default=Path('/home/zs/vspad/.local/downloads'))
    parser.add_argument('--exclude-source-maps', action='store_true')
    args = parser.parse_args()
    base, destination = args.base_assets.resolve(), args.assets_output.resolve()
    if base == destination or base in destination.parents:
        raise RuntimeError('The output must not replace or modify the frozen base assets')
    core_out = args.core_out.resolve()
    provenance = json.loads(args.core_provenance.read_text())
    files = core_inventory(core_out, provenance, args.exclude_source_maps)
    base_manifest_path = base / 'linux-runtime/guest-manifest.json'
    base_manifest = json.loads(base_manifest_path.read_text())
    info = base_manifest['architectures'][args.arch]
    if info['diskCompression'] != 'xz':
        raise RuntimeError('This offline updater expects the frozen XZ seed')
    work = OUT / args.arch
    assembled, inputs = work / 'assembled', work / 'inputs'
    stage = OUT / 'v5-stage' / args.arch
    stage.mkdir(parents=True, exist_ok=True)
    with (stage / 'update.lock').open('a') as update_lock:
        fcntl.flock(update_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        for name, key in [('kernel', 'kernelSha256'), ('kernel.config', 'kernelConfigSha256'),
                          ('packages.tsv', 'debianPackageInventorySha256')]:
            if sha(assembled / name) != info[key]:
                raise RuntimeError('The retained build inputs differ from the frozen base: ' + name)
        if sha(inputs / 'code-server.tar.gz') != info['codeServerArchiveSha256']:
            raise RuntimeError('The original paired server archive changed')
        seed = base / info['diskAsset']
        if sha(seed) != info['diskSha256']:
            raise RuntimeError('The frozen compressed seed changed')
        base_disk = stage / 'base.ext4'
        if not base_disk.exists() or sha(base_disk) != info['diskUnpackedSha256']:
            unpack_seed(seed, base_disk, info['diskUnpackedBytes'], info['diskUnpackedSha256'])
        prepared_path = stage / 'prepared-base.json'
        prepared = json.loads(prepared_path.read_text()) if prepared_path.exists() else {}
        root_metadata = assembled / 'rootfs/usr/local/share/vstab/guest-build.json'
        cached_metadata = json.loads(root_metadata.read_text()) if root_metadata.exists() else {}
        cached_overlay_path = assembled / 'rootfs/usr/local/share/vstab/core-overlay.json'
        cached_overlay = json.loads(cached_overlay_path.read_text()) if cached_overlay_path.exists() else None
        compatible_core_cache = bool(cached_overlay
            and cached_overlay.get('baseGuestBuildId') == info['guestBuildId']
            and cached_overlay.get('editorCoreSha256') == cached_metadata.get('editorCoreSha256')
            and sha(cached_overlay_path) == cached_metadata.get('components', {}).get('coreOverlaySha256')
            and all(cached_metadata.get('components', {}).get(component) == info[key] for component, key in [
                ('kernelSha256', 'kernelSha256'), ('kernelConfigSha256', 'kernelConfigSha256'),
                ('debianPackageInventorySha256', 'debianPackageInventorySha256'),
                ('serverArchiveSha256', 'codeServerArchiveSha256')]))
        reuse_prepared = (prepared.get('baseManifestSha256') == sha(base_manifest_path)
                          and ((cached_metadata.get('guestBuildId') == info['guestBuildId'] and not cached_overlay)
                               or compatible_core_cache))
        staged_core = stage / 'core-out'
        if staged_core.exists():
            shutil.rmtree(staged_core)
        staged_core.mkdir()
        for relative in files:
            target = staged_core / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            try:
                os.link(core_out / relative, target)
            except OSError:
                shutil.copyfile(core_out / relative, target)
        overlay = {'schema': 1, 'baseGuestBuildId': info['guestBuildId'],
                   'editorCoreSha256': provenance['editorCoreSha256'],
                   'baseGuestManifestSha256': sha(base_manifest_path),
                   'baseCodeServerArchiveSha256': info['codeServerArchiveSha256'],
                   'sourceProvenanceSha256': sha(args.core_provenance),
                   'sourceProvenance': provenance, 'files': files,
                   'sourceMapsIncluded': not args.exclude_source_maps,
                   'capabilities': {'localProcessHost': True}}
        (stage / 'core-overlay.json').write_text(json.dumps(overlay, indent=2) + '\n')
        paired_archive = stage / 'code-server.tar.gz'
        if not paired_archive.exists():
            os.link(inputs / 'code-server.tar.gz', paired_archive)
        elif sha(paired_archive) != info['codeServerArchiveSha256']:
            raise RuntimeError('The staged paired archive changed')
        node = Path(shutil.which('node')).resolve()
        command = ['docker', 'run', '--rm', '--privileged',
                   '--mount', f'type=bind,src={stage},dst=/inputs,readonly',
                   '--mount', f'type=bind,src={staged_core},dst=/core-out,readonly',
                   '--mount', f'type=bind,src={ROOT / "linux-runtime/guest"},dst=/guest-src,readonly',
                   '--mount', f'type=bind,src={assembled},dst=/out',
                   '--mount', f'type=bind,src={node},dst=/build-node,readonly',
                   '-e', f'VSTAB_DISK_MIB={info["diskUnpackedBytes"] // (1024 * 1024)}',
                   '-e', f'VSTAB_OUTPUT_UID={os.getuid()}', '-e', f'VSTAB_OUTPUT_GID={os.getgid()}',
                   '-e', 'VSTAB_REUSE_PREPARED_ROOT=' + ('1' if reuse_prepared else '0'),
                   args.tools_image, 'bash', '/guest-src/overlay-core-rootfs.sh']
        with (stage / 'restore-and-overlay.log').open('w') as log:
            subprocess.run(command, stdout=log, stderr=subprocess.STDOUT, check=True)
        # Refuse a source tree modified concurrently with the image update.
        core_inventory(core_out, provenance, args.exclude_source_maps)
        subprocess.run([sys.executable, str(ROOT / 'scripts/build-linux-guest.py'),
                        '--arch', args.arch, '--reuse-rootfs', '--compression', 'xz',
                        '--server-cache', str(args.server_cache), '--assets-output', str(destination)], check=True)
        receipt = {'schema': 1, 'architecture': args.arch, 'baseManifestSha256': sha(base_manifest_path),
                   'coreOverlaySha256': sha(stage / 'core-overlay.json'),
                   'sourceProvenanceSha256': sha(args.core_provenance), 'files': len(files),
                   'newManifest': str(destination / 'linux-runtime/guest-manifest.json'),
                   'method': 'Read-only frozen seed restore; replace platform core; fresh ext4; lossless XZ.',
                   'userData': 'Frozen seed home copied unchanged; installed mutable disks are never touched.'}
        (stage / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
        print(json.dumps(receipt, indent=2))


if __name__ == '__main__':
    main()
