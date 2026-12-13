#!/usr/bin/env python3
"""Pair the native local Linux client with its exact source-built editor core.

The ordinary, published code-server client is retained for external SSH. Both
clients use the same first-party Android controls, with no extension packages
or publisher engines included in this build step.
"""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import runpy
import shutil
import tempfile


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def package(legacy_assets, core, provenance_file, output):
    provenance = json.loads(provenance_file.read_text())
    if not provenance.get('capabilities', {}).get('localProcessHost'):
        raise ValueError('The core does not declare the local process host.')
    runtime = {}
    for name, entry in provenance['files'].items():
        relative = PurePosixPath(name)
        if relative.is_absolute() or '..' in relative.parts or '\\' in name:
            raise ValueError('Invalid core inventory path.')
        if not entry.get('runtime'):
            continue
        actual = core / name
        if not actual.is_file() or actual.is_symlink() or actual.stat().st_size != entry['bytes'] or digest(actual) != entry['sha256']:
            raise ValueError('Core inventory mismatch: ' + name)
        runtime[name] = entry
    canonical = ''.join(f"{name}\t{runtime[name]['sha256']}\t{runtime[name]['bytes']}\n" for name in sorted(runtime))
    if hashlib.sha256(canonical.encode()).hexdigest() != provenance['editorCoreSha256']:
        raise ValueError('Core runtime inventory digest differs.')
    entrypoint = 'vs/code/browser/workbench/workbench.js'
    if entrypoint not in runtime or 'nls.messages.js' not in runtime:
        raise ValueError('The core is missing its paired workbench or NLS.')
    source = legacy_assets / 'workbench'
    baseline = json.loads((source / 'bundle.json').read_text())
    if baseline['codeVersion'] != provenance['codeVersion'] or baseline['codeServerVersion'] != provenance['codeServerVersion']:
        raise ValueError('The SSH and Linux clients must share the pinned editor version.')
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='local-workbench-', dir=output.parent) as scratch:
        stage = Path(scratch) / 'assets'
        # SSH remains paired with a normal published remote server.
        shutil.copytree(source, stage / 'workbench')
        local = stage / 'workbench-linux'
        shutil.copytree(source, local)
        manifest = json.loads(json.dumps(baseline))
        manifest['template'] = 'workbench-linux/workbench.html'
        manifest['localProcessHost'] = True
        manifest['editorCoreSha256'] = provenance['editorCoreSha256']
        manifest['sourceCore'] = {
            'upstreamCommit': provenance['upstreamCommit'],
            'downstreamCommit': provenance['downstreamCommit'],
            'sourceOverlaySha256': provenance['sourceOverlaySha256'],
            'provenanceSha256': digest(provenance_file),
            'unchangedPublishedExtensions': True,
        }
        manifest['embeddingPatch'] = {
            'source': 'workbench/local/local-process-host.patch',
            'sourceNativeEmbedderHook': True,
            'sourceOverlaySha256': provenance['sourceOverlaySha256'],
            'compiledSha256': runtime[entrypoint]['sha256'],
        }
        # No legacy executable/resource may survive under the new namespace.
        # The SSH copy above retains the complete original asset set.
        shutil.rmtree(local / 'static/out', ignore_errors=True)
        files = {name: value for name, value in manifest['files'].items() if not name.startswith('static/out/')}
        shared = {name: value for name, value in manifest.get('sharedBackendAssets', {}).items()
                  if not name.startswith('static/out/')}
        # Ship the trusted application entry once per frontend; obtain all
        # unmodified or paired worker/resource files from the verified backend.
        for name, entry in runtime.items():
            key = 'static/out/' + name
            record = {'sha256': entry['sha256'], 'bytes': entry['bytes']}
            if name == entrypoint:
                target = local / key
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(core / name, target)
                files[key] = record
            else:
                files.pop(key, None)
                shared[key] = {**record, 'backendPath': manifest['staticPrefix'].rstrip('/') + '/out/' + name}
        manifest['files'] = files
        menu_hook = Path(__file__).resolve().parent.parent / 'workbench/local/patch-zoom-menu.py'
        local_entrypoint = local / 'static/out' / entrypoint
        manifest['zoomMenuPatch'] = runpy.run_path(str(menu_hook))['patch_file'](local_entrypoint)
        hook_root = Path(__file__).resolve().parent.parent / 'workbench/local'
        manifest['menuStabilityPatch'] = runpy.run_path(str(hook_root / 'patch-menu-stability.py'))['patch_file'](local_entrypoint)
        manifest['windowMenuPatch'] = runpy.run_path(str(hook_root / 'patch-window-menu.py'))['patch_file'](local_entrypoint)
        manifest['quickInputDismissalPatch'] = runpy.run_path(str(hook_root / 'patch-quick-input-dismissal.py'))['patch_file'](local_entrypoint)
        files['static/out/' + entrypoint] = {'sha256': digest(local_entrypoint), 'bytes': local_entrypoint.stat().st_size}
        manifest['fileCount'] = len(files)
        manifest['sharedBackendAssets'] = shared
        manifest['sharedBackendFileCount'] = len(shared)
        (local / 'bundle.json').write_text(json.dumps(manifest, indent=2) + '\n')
        (local / 'core-provenance.json').write_text(json.dumps(provenance, indent=2) + '\n')
        (local / 'SOURCES.md').write_text(
            '# Local Linux editor core\n\n'
            f"Code OSS `{provenance['upstreamCommit']}`, code-server `{provenance['downstreamCommit']}`.\n\n"
            'The first-party source patch implements local process hosting, Linux filesystem/terminal services and native Android controls. '
            'External SSH retains its published code-server frontend. Publisher extension packages and engines are downloaded normally and are not build inputs.\n')
        # This is a disposable build-cache destination. Frozen APKs and release
        # candidate input directories are never overwritten here.
        if output.exists():
            shutil.rmtree(output)
        shutil.move(stage, output)
    return {'output': str(output), 'editorCoreSha256': provenance['editorCoreSha256'],
            'linuxBackendFiles': len(shared), 'sshFrontendPreserved': True}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--legacy-assets', type=Path, required=True)
    parser.add_argument('--core-out', type=Path, required=True)
    parser.add_argument('--core-provenance', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(package(args.legacy_assets.resolve(), args.core_out.resolve(), args.core_provenance.resolve(), args.output.resolve())))
