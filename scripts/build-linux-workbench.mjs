#!/usr/bin/env node
// Build the paired editor core through upstream's exported build functions.
// Published built-in extension packages are inputs; no extension is rebuilt.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { validateWebviewCsp } from './validate-webview-csp.mjs';

const repository = resolve(import.meta.dirname, '..');
const options = {};
for (let i = 2; i < process.argv.length; i += 2) {
  const name = process.argv[i];
  if (!['--source', '--downstream', '--archive', '--platform-patch', '--out'].includes(name) || !process.argv[i + 1])
    throw new Error('Usage: build-linux-workbench.mjs --source DIR [--downstream DIR --archive TAR.GZ --platform-patch FILE --out out-vscode-reh-web-min]');
  options[name.slice(2)] = process.argv[i + 1];
}
const source = resolve(options.source || join(repository, '.local/upstream-vscode-local-build'));
const webviewBootstrap = 'vs/workbench/contrib/webview/browser/pre/index.html';
validateWebviewCsp(await readFile(join(source, 'src', webviewBootstrap), 'utf8'), 'source webview bootstrap');
const downstream = resolve(options.downstream || join(dirname(source), 'code-server-local-host-source'));
const archive = resolve(options.archive || join(dirname(source), 'linux-runtime/guest/x86_64/inputs/code-server.tar.gz'));
const platformPatch = resolve(options['platform-patch'] || join(dirname(source), 'local-process-host/platform.patch'));
const outputName = options.out || 'out-vscode-reh-web-min';
if (isAbsolute(outputName) || !/^out-[A-Za-z0-9._-]+$/.test(outputName)) throw new Error('The output must be a named out-* directory inside the source checkout.');
const output = join(source, outputName);
const spec = JSON.parse(await readFile(join(repository, 'workbench/bundle-spec.json'), 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fileHash = async path => hash(await readFile(path));
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
if (git(source, 'rev-parse', '--show-toplevel') !== source || git(source, 'rev-parse', 'HEAD') !== spec.upstreamCommit)
  throw new Error('The core source checkout is not the pinned Code OSS revision.');
if (git(downstream, 'rev-parse', '--show-toplevel') !== downstream || git(downstream, 'rev-parse', 'HEAD') !== spec.serverProductCommit)
  throw new Error('The downstream source is not the matching code-server release revision.');
if (await fileHash(archive) !== spec.artifactSha256) throw new Error('The published paired editor archive digest differs from its pin.');
await stat(platformPatch);

const series = (await readFile(join(downstream, 'patches/series'), 'utf8')).split(/\r?\n/)
  .map(line => line.replace(/#.*/, '').trim()).filter(Boolean);
if (!series.length || series.some(name => !/^[A-Za-z0-9._-]+\.diff$/.test(name))) throw new Error('Invalid downstream patch series.');
const downstreamPatches = await Promise.all(series.map(async name => ({ name, sha256: await fileHash(join(downstream, 'patches', name)) })));

// The upstream bundler embeds the published package metadata for browser
// built-ins. Read that metadata from the verified archive, never from a failed
// or partial source-extension build left in .build/extensions.
const prefix = `code-server-${spec.codeServerVersion}-linux-amd64/lib/vscode/`;
const archiveNames = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\n');
const metadata = archiveNames.filter(name => name.startsWith(prefix + 'extensions/') &&
  /^[^/]+\/(?:package\.json|package\.nls\.json|readme(?:\.txt|\.md)?|changelog(?:\.txt|\.md)?)$/i.test(name.slice((prefix + 'extensions/').length)));
if (!metadata.some(name => name.endsWith('/package.json'))) throw new Error('The published editor archive contains no built-in package metadata.');
const builtinStage = join(source, '.build/extensions');
await rm(builtinStage, { recursive: true, force: true });
await mkdir(builtinStage, { recursive: true });
execFileSync('tar', ['-xzf', archive, '--directory', builtinStage, '--strip-components=4', '--files-from=-'], {
  input: metadata.join('\n') + '\n', maxBuffer: 1024 * 1024,
});
const publishedProduct = JSON.parse(execFileSync('tar', ['-xOf', archive, prefix + 'product.json'], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }));
if (publishedProduct.commit !== spec.serverProductCommit || publishedProduct.codeServerVersion !== spec.codeServerVersion || publishedProduct.quality !== 'stable')
  throw new Error('The published editor product does not match the paired server.');
await writeFile(join(source, 'product.json'), JSON.stringify(publishedProduct, null, '\t') + '\n');
process.env.BUILD_SOURCEVERSION = spec.serverProductCommit;
process.chdir(source);

const { checkApiProposalNamesTask, copyCodiconsTask } = await import(pathToFileURL(join(source, 'build/lib/compilation.ts')));
await checkApiProposalNamesTask();
await copyCodiconsTask();
const generatedInputs = {};
for (const name of ['src/vs/platform/extensions/common/extensionsApiProposals.ts', 'src/vs/base/browser/ui/codicons/codicon/codicon.ttf']) {
  if ((await stat(join(source, name))).size === 0) throw new Error('Missing generated core build input: ' + name);
  generatedInputs[name] = await fileHash(join(source, name));
}

// Capture a complete, replayable source overlay, including new first-party
// files, rather than attributing modified code to an upstream commit alone.
function captureSourceOverlay() {
  const parts = [execFileSync('git', ['-C', source, 'diff', '--binary', 'HEAD'])];
  const added = git(source, 'ls-files', '--others', '--exclude-standard').split('\n')
    .filter(name => name && !name.startsWith(outputName)).sort();
  for (const name of added) {
    try { parts.push(execFileSync('git', ['diff', '--no-index', '--binary', '--', '/dev/null', name], { cwd: source })); }
    catch (error) { if (error.status !== 1 || !error.stdout) throw error; parts.push(error.stdout); }
  }
  return Buffer.concat(parts);
}
const sourceOverlay = captureSourceOverlay();
await writeFile(output + '-source.patch', sourceOverlay);

const { runEsbuildTranspile, runEsbuildBundle } = await import(pathToFileURL(join(source, 'build/lib/esbuild.ts')));
await runEsbuildTranspile('out-build', true);
await writeFile(join(source, 'out-build/date'), publishedProduct.date || git(downstream, 'show', '-s', '--format=%cI', 'HEAD'));
await runEsbuildBundle(outputName, true, true, 'server-web');
if (hash(captureSourceOverlay()) !== hash(sourceOverlay)) throw new Error('The core source changed during the build; rebuild from a frozen snapshot.');

const required = [
  'server-main.js', 'server-cli.js', 'bootstrap-fork.js',
  'vs/workbench/api/node/extensionHostProcess.js', 'vs/workbench/api/worker/extensionHostWorkerMain.js',
  'vs/platform/terminal/node/ptyHostMain.js', 'vs/platform/files/node/watcher/watcherMain.js',
  'vs/code/browser/workbench/workbench.js', 'vs/code/browser/workbench/workbench.css',
  'vs/workbench/contrib/webview/browser/pre/index.html', 'vs/workbench/contrib/webview/browser/pre/service-worker.js',
  'nls.messages.js', 'nls.messages.json', 'nls.keys.json', 'nls.metadata.json',
];
for (const name of required) if (!(await stat(join(output, name))).isFile()) throw new Error('The core bundle is incomplete: ' + name);
validateWebviewCsp(await readFile(join(output, webviewBootstrap), 'utf8'), 'emitted webview bootstrap');
if (!(await readFile(join(output, 'vs/code/browser/workbench/workbench.js'), 'utf8')).includes('localProcessHost') ||
    !(await readFile(join(output, 'vs/workbench/api/node/extensionHostProcess.js'), 'utf8')).includes('transportAuthority'))
  throw new Error('The emitted core does not contain the complete first-party local host integration.');
const files = {};
async function inventory(directory) {
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await inventory(path);
    else if (entry.isFile()) {
      const name = relative(output, path).split('\\').join('/');
      files[name] = { bytes: (await stat(path)).size, sha256: await fileHash(path), runtime: !name.endsWith('.map') };
    } else throw new Error('Unexpected non-file core build output.');
  }
}
await inventory(output);
const canonical = entries => Buffer.from(entries.map(([name, entry]) => `${name}\t${entry.sha256}\t${entry.bytes}\n`).join(''));
const sortedFiles = Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
const editorCoreSha256 = hash(canonical(sortedFiles.filter(([, entry]) => entry.runtime)));
const lockHashes = {};
for (const name of ['pnpm-lock.yaml', 'build/pnpm-lock.yaml', 'extensions/pnpm-lock.yaml']) lockHashes[name] = await fileHash(join(source, name));
const tools = {};
const buildRequire = createRequire(join(source, 'build/next/index.ts'));
for (const name of ['esbuild', 'typescript', 'glob', 'svgo']) {
  let directory = dirname(buildRequire.resolve(name));
  while (directory !== dirname(directory)) {
    try {
      const path = join(directory, 'package.json');
      const bytes = await readFile(path); const value = JSON.parse(bytes);
      if (typeof value.name === 'string' && typeof value.version === 'string') {
        tools[name] = { resolvedPackageName: value.name, version: value.version, packageJsonSha256: hash(bytes) }; break;
      }
    } catch { /* Continue to the resolved package root. */ }
    directory = dirname(directory);
  }
  if (!tools[name]) throw new Error('Cannot record the resolved build tool: ' + name);
}
const provenance = {
  schema: 1, output, runtimeDestination: '/opt/code-server/lib/vscode/out',
  capabilities: { localProcessHost: true },
  editorCoreSha256, editorCoreHashFormat: 'UTF-8 relativePath<TAB>sha256<TAB>bytes<LF>, lexically sorted; runtime files excluding .map and external provenance',
  outputTreeSha256: hash(canonical(sortedFiles)),
  upstreamRepository: spec.upstreamRepository, upstreamCommit: spec.upstreamCommit,
  codeVersion: spec.codeVersion, codeServerVersion: spec.codeServerVersion,
  downstreamRepository: spec.downstreamRepository, downstreamCommit: spec.serverProductCommit, downstreamPatches,
  publishedArchive: { url: spec.artifactUrl, sha256: spec.artifactSha256 },
  publishedBuiltinsRebuilt: false, builtinMetadataFiles: metadata.length,
  platformPatchSha256: await fileHash(platformPatch), sourceOverlaySha256: hash(sourceOverlay),
  nodeVersion: process.version, tools, lockHashes, generatedInputs,
  builder: { script: 'scripts/build-linux-workbench.mjs', sha256: await fileHash(import.meta.filename),
    inputs: { 'scripts/validate-webview-csp.mjs': await fileHash(join(repository, 'scripts/validate-webview-csp.mjs')) } },
  steps: ['checkApiProposalNamesTask()', 'copyCodiconsTask()', 'runEsbuildTranspile(out-build,true)', `runEsbuildBundle(${outputName},true,true,server-web)`],
  validation: { requiredRuntimeFilesPresent: true, inlineWebviewCspHashesMatch: true, upstreamPostprocessedJavaScriptSyntaxCheck: true, fullTypeCheckClaimed: false },
  files,
};
await writeFile(output + '-provenance.json', JSON.stringify(provenance, null, 2) + '\n');
console.log(JSON.stringify({ output, provenance: output + '-provenance.json', fileCount: Object.keys(files).length,
  runtimeFileCount: Object.values(files).filter(entry => entry.runtime).length,
  bytes: Object.values(files).reduce((total, entry) => total + entry.bytes, 0) }));
