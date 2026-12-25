#!/bin/bash
set -euo pipefail
repo=${1:?Pass a local Ghost233/dsh-live-compact-sqlite checkout}
out=${2:?Pass an output directory}
base=84ef8816d013a2ae35a39b9a582d920c760529d1
here=$(cd "$(dirname "$0")" && pwd -P)
mkdir -p "$out"
out=$(cd "$out" && pwd -P)
stage=$(mktemp -d "${TMPDIR:-/tmp}/ghost-compact.XXXXXXXX")
mkdir "$stage/source"
git -C "$repo" archive "$base" | tar -xf - -C "$stage/source"
git -C "$stage/source" apply --check "$here/live-compact-10.3.4.patch"
git -C "$stage/source" apply "$here/live-compact-10.3.4.patch"
node --input-type=module - "$stage/source/package.json" <<'JS'
import {readFileSync, writeFileSync} from "node:fs";
const path = process.argv[2];
const pkg = JSON.parse(readFileSync(path));
if (pkg.name !== "dsh-live-compact" || pkg.version !== "10.3.4") throw Error("Unexpected base");
pkg.version = "10.3.5-fix.0";
writeFileSync(path, JSON.stringify(pkg, null, 2) + "\n");
JS
node --check "$stage/source/plan.js"
node --check "$stage/source/index.js"
(cd "$stage/source" && npm pack --ignore-scripts --pack-destination "$out")
printf "Adapter sources for inspection: %s\n" "$stage/source"
