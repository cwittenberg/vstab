#!/usr/bin/env python3
"""Package a verified, architecture-independent editor component update."""
import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import tarfile

ROOT = Path(__file__).resolve().parents[1]


def sha(data):
    return hashlib.sha256(data).hexdigest()


def package(core, provenance_path, base_manifest_path, guest_source, output):
    provenance = json.loads(provenance_path.read_text())
    base = json.loads(base_manifest_path.read_text())
    if provenance.get('capabilities', {}).get('localProcessHost') is not True:
        raise ValueError('A genuine local-process core is required')
    files = {}
    sources = {}
    for name, record in sorted(provenance['files'].items()):
        if not record.get('runtime'):
            continue
        relative = PurePosixPath(name)
        source = core / name
        if relative.is_absolute() or '..' in relative.parts or '\\' in name or source.is_symlink():
            raise ValueError('Invalid core output path')
        data = source.read_bytes()
        if len(data) != record['bytes'] or sha(data) != record['sha256']:
            raise ValueError('The frozen source core changed: ' + name)
        files[name] = {'sha256': sha(data), 'bytes': len(data)}
        sources['core/' + name] = source
    canonical = ''.join(f'{name}\t{record["sha256"]}\t{record["bytes"]}\n' for name, record in files.items())
    if sha(canonical.encode()) != provenance['editorCoreSha256']:
        raise ValueError('The core inventory identity differs')
    manifest = {'schema': 1, 'platformApiVersion': 1, 'dataSchemaVersion': 1,
                'codeVersion': provenance['codeVersion'], 'serverVersion': provenance['codeServerVersion'],
                'nodeVersion': 'v24.22.1', 'editorCoreSha256': provenance['editorCoreSha256'],
                'sourceProvenanceSha256': sha(provenance_path.read_bytes()), 'files': files,
                'bases': {abi: {key: record[key] for key in ['codeServerArchiveSha256', 'kernelSha256', 'debianPackageInventorySha256']}
                          for abi, record in base['architectures'].items()}}
    for record in base['architectures'].values():
        if record['nodeVersion'] != manifest['nodeVersion']:
            raise ValueError('The retained Node runtime does not match')
    for name in ['supervisor.cjs', 'platform-update.cjs']:
        sources[name] = guest_source / name
    overlay = {'schema': 1, 'editorCoreSha256': manifest['editorCoreSha256'],
               'sourceProvenanceSha256': manifest['sourceProvenanceSha256'],
               'capabilities': {'localProcessHost': True}, 'files': files,
               'baseGuestBuildIds': {abi: record['guestBuildId'] for abi, record in base['architectures'].items()}}
    generated = {'core-overlay.json': (json.dumps(overlay, indent=2) + '\n').encode()}
    entries = {}
    for name, source in sources.items():
        if not source.is_file() or source.is_symlink():
            raise ValueError('Platform updates require regular source files')
        data = source.read_bytes()
        entries[name] = {'sha256': sha(data), 'bytes': len(data)}
    for name, data in generated.items():
        entries[name] = {'sha256': sha(data), 'bytes': len(data)}
    manifest['entries'] = dict(sorted(entries.items()))
    manifest_bytes = (json.dumps(manifest, indent=2) + '\n').encode()
    destination = output / 'linux-runtime'
    destination.mkdir(parents=True, exist_ok=True)
    # Android's asset packager transparently expands .gz and strips its suffix.
    # Keep the gzip stream opaque; the guest mount gives it a .tar.gz filename.
    payload = destination / 'platform-update.bin'
    with payload.open('wb') as stream, gzip.GzipFile(fileobj=stream, mode='wb', mtime=0, compresslevel=9) as compressed, tarfile.open(fileobj=compressed, mode='w|', format=tarfile.USTAR_FORMAT) as archive:
        def add(name, data):
            item = tarfile.TarInfo(name)
            item.uid = item.gid = 0
            item.mode = 0o644
            item.mtime = 0
            item.size = len(data)
            archive.addfile(item, io.BytesIO(data))
        add('manifest.json', manifest_bytes)
        for name in sorted(entries):
            add(name, generated[name] if name in generated else sources[name].read_bytes())
    bootstrap = (guest_source / 'platform-update.cjs').read_bytes()
    (destination / 'platform-update.cjs').write_bytes(bootstrap)
    init = (guest_source / 'platform-init').read_bytes()
    (destination / 'platform-init').write_bytes(init)
    result = {**manifest, 'archiveAsset': 'linux-runtime/platform-update.bin',
              'archiveSha256': sha(payload.read_bytes()), 'archiveBytes': payload.stat().st_size,
              'manifestSha256': sha(manifest_bytes), 'bootstrapAsset': 'linux-runtime/platform-update.cjs',
              'bootstrapSha256': sha(bootstrap), 'initAsset': 'linux-runtime/platform-init', 'initSha256': sha(init)}
    (destination / 'platform-update.json').write_text(json.dumps(result, indent=2) + '\n')
    return {'output': str(output), 'editorCoreSha256': manifest['editorCoreSha256'],
            'archiveBytes': payload.stat().st_size, 'archiveSha256': result['archiveSha256'],
            'manifestSha256': result['manifestSha256']}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--core-out', required=True, type=Path)
    parser.add_argument('--core-provenance', required=True, type=Path)
    parser.add_argument('--base-manifest', required=True, type=Path)
    parser.add_argument('--guest-source', type=Path, default=ROOT / 'linux-runtime/guest')
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(package(args.core_out, args.core_provenance, args.base_manifest, args.guest_source, args.output)))
