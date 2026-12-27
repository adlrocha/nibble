#!/usr/bin/env bash
# tests/pi_roam_install_test.sh — the Pi Roam install script, against a fake HOME:
# it copies the plugins (sources only, stale files removed), installs the CLI only
# when missing, and never starts a server. No real npm, no real Pi.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASSED=0
fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { PASSED=$((PASSED + 1)); echo "ok - $*"; }

export HOME="$WORK/home"
export PI_CONFIG_DIR="$HOME/.config/pi"
export PI_ROAM_SKIP_CLI=1
mkdir -p "$HOME/bin" "$WORK/repo"
export PATH="$HOME/bin:/usr/bin:/bin"

# A plugin source tree with the files the sync must keep and the ones it must drop.
mkdir -p "$WORK/repo/pi-roam/plugins/link-inbox/test"
echo '{"name":"adlrocha.link-inbox"}' >"$WORK/repo/pi-roam/plugins/link-inbox/plugin.json"
echo 'export {}' >"$WORK/repo/pi-roam/plugins/link-inbox/server.ts"
echo 'node_modules' >"$WORK/repo/pi-roam/plugins/link-inbox/test/keep.ts"
mkdir -p "$WORK/repo/pi-roam/plugins/link-inbox/node_modules/x"
echo 'junk' >"$WORK/repo/pi-roam/plugins/link-inbox/node_modules/x/junk.ts"
echo 'compiled' >"$WORK/repo/pi-roam/plugins/link-inbox/server.js"

# A fake pi-roam CLI that records `apply`, and a fake npm that must never run.
printf '#!/bin/sh\necho "$@" >>"%s/pi-roam.log"\nexit 1\n' "$WORK" >"$HOME/bin/pi-roam"
printf '#!/bin/sh\necho "$@" >>"%s/npm.log"\nexit 0\n' "$WORK" >"$HOME/bin/npm"
chmod +x "$HOME/bin/pi-roam" "$HOME/bin/npm"

"$ROOT/scripts/install-pi-roam.sh" "$WORK/repo" >/dev/null

TARGET="$PI_CONFIG_DIR/plugins/link-inbox"
[ -f "$TARGET/plugin.json" ] || fail "plugin.json not installed"
[ -f "$TARGET/test/keep.ts" ] || fail "test sources not installed"
[ ! -e "$TARGET/node_modules" ] || fail "node_modules copied"
[ ! -e "$TARGET/server.js" ] || fail "build output copied"
pass "plugin sources synced, node_modules and build output excluded"

# A second run removes files that went away upstream, and stays idempotent.
echo 'stale' >"$TARGET/stale.ts"
"$ROOT/scripts/install-pi-roam.sh" "$WORK/repo" >/dev/null
[ ! -e "$TARGET/stale.ts" ] || fail "stale file kept"
pass "stale files removed on re-install"

# The CLI is installed only when missing: no npm call happened so far (a CLI was present).
[ ! -e "$WORK/npm.log" ] || fail "npm ran although a CLI was present"
export PI_ROAM_SKIP_CLI=0
rm "$HOME/bin/pi-roam"
"$ROOT/scripts/install-pi-roam.sh" "$WORK/repo" >/dev/null
grep -q 'install -g @earendil-works/pi-roam' "$WORK/npm.log" || fail "npm install not attempted without a CLI"
pass "CLI installed with npm when missing"

# `apply` is best-effort: a running Pi gets it, no Pi is not an error. The run without a CLI added no call.
APPLY_BEFORE="$(grep -c '^apply' "$WORK/pi-roam.log")"
[ "$APPLY_BEFORE" -eq 2 ] || fail "expected one apply per run with a CLI present, got $APPLY_BEFORE"
printf '#!/bin/sh\necho "$@" >>"%s/pi-roam.log"\nexit 1\n' "$WORK" >"$HOME/bin/pi-roam"
chmod +x "$HOME/bin/pi-roam"
"$ROOT/scripts/install-pi-roam.sh" "$WORK/repo" >/dev/null
[ "$(grep -c '^apply' "$WORK/pi-roam.log")" -eq 3 ] || fail "apply count wrong after the runs (no apply without a CLI)"
pass "apply attempted only when a CLI is present, failure tolerated"

echo "PASS ($PASSED)"
