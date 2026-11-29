# Workbench tools

## Paired Linux editor core

`scripts/build-linux-workbench.mjs` builds the browser, server, Node extension host and browser workers as one matching core. It uses the exported Code OSS build functions and retains the original published built-in extensions. Public extension packages are not changed.

The pins are in `workbench/bundle-spec.json`: Code OSS `69047191fc427f2f92828279aae1d90d8eeda7ab` (1.146.0), paired code-server `9cc1033c190703416bbd5ec95d8f7db9f3edb63d` (4.146.0), and the published Linux archive SHA-256. `local-process-host.patch` is the complete patch against that pristine Code OSS commit, including the matching code-server patch series and VStab platform integration. Apply it once; do not apply the code-server series separately.

Use Node 24.22.1 and the source's pinned pnpm 12.16.0. Provision the Code OSS root, `build/` and `extensions/` dependencies from their frozen lockfiles. The qualified build reused an installed dependency store with those locks; it did not compile built-in or third-party extensions.

For a fresh source checkout, with the verified published archive already downloaded:

```sh
VSTAB_ROOT="$PWD"
VSTAB_CORE="$VSTAB_ROOT/.local/upstream-vscode-local-build"
VSTAB_DOWNSTREAM="$VSTAB_ROOT/.local/code-server-local-host-source"
VSTAB_ARCHIVE="$VSTAB_ROOT/.local/linux-runtime/guest/x86_64/inputs/code-server.tar.gz"

git clone https://github.com/microsoft/vscode "$VSTAB_CORE"
git -C "$VSTAB_CORE" checkout --detach 69047191fc427f2f92828279aae1d90d8eeda7ab
git -C "$VSTAB_CORE" apply "$VSTAB_ROOT/workbench/local/local-process-host.patch"
git clone https://github.com/coder/code-server "$VSTAB_DOWNSTREAM"
git -C "$VSTAB_DOWNSTREAM" checkout --detach 9cc1033c190703416bbd5ec95d8f7db9f3edb63d

pnpm --dir "$VSTAB_CORE" install --frozen-lockfile --ignore-scripts
pnpm --dir "$VSTAB_CORE/build" install --frozen-lockfile --ignore-scripts
pnpm --dir "$VSTAB_CORE/extensions" install --frozen-lockfile --ignore-scripts

node scripts/build-linux-workbench.mjs \
  --source "$VSTAB_CORE" \
  --downstream "$VSTAB_DOWNSTREAM" \
  --archive "$VSTAB_ARCHIVE" \
  --platform-patch "$VSTAB_ROOT/workbench/local/local-process-host.patch"
```

The builder checks source and archive pins, records the resolved build tools and three dependency-lock hashes, and rejects source changes during compilation. It emits `out-vscode-reh-web-min/`, adjacent `-provenance.json`, and a complete `-source.patch`. The latter is the authoritative snapshot of the code actually compiled; `platformPatchSha256` separately records the supplied patch input.

Guest packaging consumes every `runtime: true` entry in the provenance inventory, including all NLS companions; `.map` files are diagnostic outputs. Do not mix a new browser bundle with old server, worker or NLS files. `scripts/update-linux-guest-core.py` validates this inventory before overlaying the paired core into an existing pinned guest.

`editorCoreSha256` hashes the concatenation of `relativePath<TAB>sha256<TAB>bytes<LF>` for runtime entries in lexical path order. The frozen source build has core hash `a29c7d53962872bcaba589ba4d0bd2866f70bd679fc17bd7b049ee94a59f8f96` and complete source-patch hash `ece84670753c0d645f11b575f7146ead10b7473ccf3e84df4620b4b7bf8eb505`. This records build provenance; Android product-flow evidence is captured separately against the actual APK.

## Native workbench controls

Run from the repository root:

```sh
npm ci --prefix workbench/local --ignore-scripts --no-audit --no-fund
npm run build --prefix workbench/local
npm test --prefix workbench/local
```

The legacy published-core path applies `patch-workbench.py` through `scripts/package-workbench.py`, with pinned input hashes. The paired source-built core uses its source-native embedder hooks instead of applying that minified patch.

Both packaging paths then apply `patch-zoom-menu.py` to register Android's
**View → Appearance** zoom actions in the real workbench menu. Each bundle's
`zoomMenuPatch` records the hook source, input and output hashes; the underlying
source-core provenance remains the build input. Run its checks with
`python3 workbench/local/test-zoom-menu.py`.

`patch-menu-stability.py` keeps menus open during Android keyboard resizing;
`patch-window-menu.py` adds **File → Close Window** and removes the server-stop
action. Both frontends record each hook's input and output hashes in `bundle.json`.
Run their checks with `python3 workbench/local/test-menu-stability.py` and
`python3 workbench/local/test-window-menu.py`.
