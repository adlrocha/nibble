#!/usr/bin/env bash
# Link inbox: strict checks and server tests in the checkout, then the standalone plugin's browser tests from a
# clean copy outside this repository (the plugin builder treats a monorepo's local node_modules as external code).
set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
PLUGIN="$ROOT/pi-roam/plugins/link-inbox"

cd "$PLUGIN"
npm ci --ignore-scripts
npm run check
npm test

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir "$TMP/plugin"
tar --exclude=node_modules --exclude=.git -cf - -C "$PLUGIN" . | tar -xf - -C "$TMP/plugin"
cd "$TMP/plugin"
npm ci --ignore-scripts
# The running app's API is external to the plugin in production; mirror that layout for the standalone builder.
mv node_modules/@earendil-works/pi-roam "$TMP/pi-roam"
ln -s "$TMP/plugin/node_modules" "$TMP/pi-roam/node_modules"
ln -s "$TMP/pi-roam" node_modules/@earendil-works/pi-roam
npm run test:page
