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
mkdir -p "$HOME/bin" "$WORK/repo/roam-plugin"
export PATH="$HOME/bin:/usr/bin:/bin"

# A plugin source tree with the files the sync must keep and the ones it must drop.
mkdir -p "$WORK/repo/pi-roam/plugins/link-inbox/test"
echo '{"name":"adlrocha.link-inbox"}' >"$WORK/repo/pi-roam/plugins/link-inbox/plugin.json"
echo 'export {}' >"$WORK/repo/pi-roam/plugins/link-inbox/server.ts"
printf '{\n\t"devDependencies": {\n\t\t"@earendil-works/pi-roam": "1.12.0"\n\t}\n}\n' >"$WORK/repo/roam-plugin/package.json"
echo 'node_modules' >"$WORK/repo/pi-roam/plugins/link-inbox/test/keep.ts"
mkdir -p "$WORK/repo/pi-roam/plugins/link-inbox/node_modules/x"
echo 'junk' >"$WORK/repo/pi-roam/plugins/link-inbox/node_modules/x/junk.ts"
echo 'compiled' >"$WORK/repo/pi-roam/plugins/link-inbox/server.js"

# A fake pi-roam CLI that records status/apply, and a fake npm that must not run with a CLI present.
cat >"$HOME/bin/pi-roam" <<EOF
#!/bin/sh
echo "\$@" >>"$WORK/pi-roam.log"
case "\$1" in
status) exit "\${PI_ROAM_STATUS:-0}" ;;
apply) exit "\${PI_ROAM_APPLY:-0}" ;;
esac
exit 0
EOF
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
"$ROOT/scripts/install-pi-roam.sh" "$WORK/repo" >/dev/null
[ ! -e "$WORK/npm.log" ] || fail "npm ran with a CLI present and PI_ROAM_SKIP_CLI=0"
pass "CLI-present runs never invoke npm, even without the skip flag"

rm "$HOME/bin/pi-roam"
"$ROOT/scripts/install-pi-roam.sh" "$WORK/repo" >/dev/null
grep -Eq 'install -g @earendil-works/pi-roam@1\.12\.0$' "$WORK/npm.log" || fail "npm install not attempted without a CLI"
pass "CLI installed with npm when missing"

# `apply` runs only when status finds a running Pi. The run without a CLI added no call.
APPLY_BEFORE="$(grep -c '^apply' "$WORK/pi-roam.log")"
[ "$APPLY_BEFORE" -eq 3 ] || fail "expected one apply per run with a CLI present, got $APPLY_BEFORE"
cat >"$HOME/bin/pi-roam" <<EOF
#!/bin/sh
echo "\$@" >>"$WORK/pi-roam.log"
case "\$1" in
status) exit "\${PI_ROAM_STATUS:-0}" ;;
apply) exit "\${PI_ROAM_APPLY:-0}" ;;
esac
exit 0
EOF
chmod +x "$HOME/bin/pi-roam"
out=$(PI_ROAM_APPLY=1 "$ROOT/scripts/install-pi-roam.sh" "$WORK/repo")
grep -q 'Pi Roam is running but apply failed' <<<"$out" || fail "an apply failure was misreported: $out"
[ "$(grep -c '^apply' "$WORK/pi-roam.log")" -eq 4 ] || fail "apply count wrong after the runs (no apply without a CLI)"
pass "apply is conditional on status and a running Pi's apply failure is warned"

# A failed global npm install never aborts the rest of nibble's install.
rm "$HOME/bin/pi-roam"
printf '#!/bin/sh\necho "$@" >>"%s/npm.log"\nexit 1\n' "$WORK" >"$HOME/bin/npm"
chmod +x "$HOME/bin/npm"
out=$("$ROOT/scripts/install-pi-roam.sh" "$WORK/repo")
grep -q 'Could not install Pi Roam with npm' <<<"$out" || fail "npm failure was not reported: $out"
pass "an npm install failure is non-fatal and reported"

# Linux follows XDG_CONFIG_HOME unless PI_CONFIG_DIR explicitly overrides it.
printf '#!/bin/sh\necho "$@" >>"%s/pi-roam.log"\nexit 0\n' "$WORK" >"$HOME/bin/pi-roam"
chmod +x "$HOME/bin/pi-roam"
unset PI_CONFIG_DIR
export XDG_CONFIG_HOME="$WORK/xdg"
"$ROOT/scripts/install-pi-roam.sh" "$WORK/repo" >/dev/null
[ -f "$XDG_CONFIG_HOME/pi/plugins/link-inbox/plugin.json" ] || fail "XDG_CONFIG_HOME was ignored"
pass "plugin sync follows XDG_CONFIG_HOME on Linux"
unset XDG_CONFIG_HOME
export PI_CONFIG_DIR="$HOME/.config/pi"

# Node 26.0 through 26.14 is warned about; the documented floor matches the plugin package.
printf '#!/bin/sh\necho 26.0.0\n' >"$HOME/bin/node"
chmod +x "$HOME/bin/node"
out=$("$ROOT/scripts/install-pi-roam.sh" "$WORK/repo")
grep -q 'Node 26.0.0 found; Pi Roam plugins need Node 26.15.1 or newer' <<<"$out" || fail "old Node was not reported: $out"
rm "$HOME/bin/node"
pass "Node below 26.15.1 is reported"

# The CLI install precedes install_roam_plugin, so a fresh host also gets nibble-sessions and the skills link.
CLI_LINE="$(grep -n 'scripts/install-pi-roam.sh" "$REPO_DIR"' "$ROOT/install.sh" | head -1 | cut -d: -f1)"
ROAM_LINE="$(grep -n '^install_roam_plugin$' "$ROOT/install.sh" | head -1 | cut -d: -f1)"
[ "$CLI_LINE" -lt "$ROAM_LINE" ] || fail "install_roam_plugin runs before the CLI install"
pass "the CLI install precedes nibble-sessions and skills setup"

# A failing sync doesn't take the rest of nibble's install with it.
mkdir -p "$WORK/broken/scripts"
printf '#!/bin/sh\nexit 1\n' >"$WORK/broken/scripts/install-pi-roam.sh"
chmod +x "$WORK/broken/scripts/install-pi-roam.sh"
out="$(REPO_DIR="$WORK/broken" RUN_PI_ROAM=true bash -euo pipefail -c "
    step() { echo \"step: \$*\"; }; ok() { echo \"ok: \$*\"; }; warn() { echo \"warn: \$*\"; }
    $(sed -n '/^if \[ "$RUN_PI_ROAM" = true \]; then$/,/^fi$/p' "$ROOT/install.sh")
    echo went on; echo failed=\$ROAM_SYNC_FAILED")" || fail "a failing plugin sync stopped the install"
grep -q '^warn: The Pi Roam plugins were not installed' <<<"$out" || fail "a failing plugin sync was not reported: $out"
grep -q '^failed=1$' <<<"$out" || fail "the later step isn't told of the failed sync: $out"
grep -q '^went on$' <<<"$out" || fail "the install did not go on: $out"
pass "a failing plugin sync is reported and the install goes on"

# The installer takes one version for all of nibble's plugins, so all must be checked against that one.
versions="$(git -C "$ROOT" ls-files 'roam-plugin/package.json' 'pi-roam/*package.json' | while read -r file; do
    node -p 'require(process.argv[1]).devDependencies["@earendil-works/pi-roam"]' "$ROOT/$file"
done)"
[ "$(wc -l <<<"$versions")" -ge 3 ] || fail "not every plugin was looked at: $versions"
[ "$(sort -u <<<"$versions" | wc -l)" = 1 ] || fail "the plugins are checked against different versions of Pi Roam: $versions"
grep -Eqx '[0-9]+(\.[0-9]+){2}' <<<"$(sort -u <<<"$versions")" || fail "not one exact version of Pi Roam: $versions"
pass "every plugin is checked against the Pi Roam that the installer takes"

echo "PASS ($PASSED)"
