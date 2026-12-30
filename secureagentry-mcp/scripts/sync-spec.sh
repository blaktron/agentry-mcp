#!/usr/bin/env bash
# Refresh the vendored Agentry API contract from a local checkout of
# blaktron/agentry, then regenerate the action catalog.
#
# schemas/openapi.yaml becomes spec/openapi.yaml: the paths, the schemas, and
# in x-access who may call each operation and with which scopes.
#
# Usage: scripts/sync-spec.sh [path-to-agentry-checkout]   (default ../agentry)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# The registry-API server sits one level down in this repository, so the core
# checkout is two levels up from here; pass a path to use another.
src="${1:-$here/../../agentry}"

[ -f "$src/schemas/openapi.yaml" ] || { echo "no openapi.yaml under $src" >&2; exit 1; }

cp "$src/schemas/openapi.yaml" "$here/spec/openapi.yaml"

python3 - "$src" "$here" <<'PY'
import json, subprocess, sys, hashlib, datetime

src, here = sys.argv[1], sys.argv[2]

def git(*args):
    return subprocess.check_output(["git", "-C", src, *args], text=True).strip()

spec_bytes = open(f"{here}/spec/openapi.yaml", "rb").read()

json.dump({
    "source": "https://github.com/blaktron/agentry/blob/main/schemas/openapi.yaml",
    "commit": git("rev-parse", "HEAD"),
    "committedAt": git("log", "-1", "--format=%cI"),
    "vendoredAt": datetime.datetime.now(datetime.UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "sha256": hashlib.sha256(spec_bytes).hexdigest(),
    "note": "Vendored copy of the Agentry API contract. Refresh with "
            "scripts/sync-spec.sh, then npm run generate. CI fails if "
            "src/catalog.generated.ts does not match this file.",
}, open(f"{here}/spec/PROVENANCE.json", "w"), indent=2)
open(f"{here}/spec/PROVENANCE.json", "a").write("\n")

print(f"vendored openapi.yaml from {git('rev-parse', '--short', 'HEAD')}")
PY

node "$here/scripts/generate-catalog.mjs"
