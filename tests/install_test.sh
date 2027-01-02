#!/usr/bin/env bash
# End-to-end tests for the one-command install path of install.sh (what it
# does when piped into bash, as in `curl … | bash`) and for uninstall.sh's
# cleanup of the checkout it creates.
#
# The repository the installer fetches is a throwaway local one. Its
# install.sh is the real script's preamble (everything before flag parsing:
# fetching, checkout detection, the re-run hints) followed by lines that
# record how it was run, so nothing is ever built or installed.
#
#   tests/install_test.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
INSTALLER="$ROOT/install.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASSED=0
fail() {
    echo "FAIL: $*" >&2
    exit 1
}
pass() {
    PASSED=$((PASSED + 1))
    echo "ok - $*"
}
skip() { echo "skip - $*"; }

PREAMBLE="$(sed '/^# ── Parse flags/,$d' "$INSTALLER")"
# The cut must end after the hints and before any install step, or the stub
# below would run real install steps.
{ grep -q '^RERUN=' <<<"$PREAMBLE" && ! grep -q '^step "Checking prerequisites"' <<<"$PREAMBLE"; } \
    || fail "install.sh preamble split changed: expected RERUN= before '# ── Parse flags'"

UPSTREAM="$WORK/upstream"
git init --quiet --initial-branch=main "$UPSTREAM"
git -C "$UPSTREAM" config user.email test@example.com
git -C "$UPSTREAM" config user.name test
printf '[package]\nname = "nibble"\n' >"$UPSTREAM/Cargo.toml"
cp "$ROOT/uninstall.sh" "$UPSTREAM/uninstall.sh"
# Commits an install.sh that reports as version $1.
write_stub() {
    {
        printf '%s\n' "$PREAMBLE"
        cat <<EOF
{
    echo "version=$1"
    echo "args=\$*"
    echo "dir=\$REPO_DIR"
    echo "cwd=\$(pwd)"
    echo "caller=\$CALLER_DIR"
    echo "update=\$RERUN"
    echo "rebuild=\$(rerun_with --rebuild)"
    if [ -t 0 ]; then echo "stdin=tty"; else echo "stdin=other"; fi
} >"\$RECORD"
EOF
    } >"$UPSTREAM/install.sh"
    git -C "$UPSTREAM" add -A
    git -C "$UPSTREAM" commit --quiet -m "$1"
}
write_stub v1
git -C "$UPSTREAM" tag v1
write_stub v2

export RECORD="$WORK/record"
export NIBBLE_REPO_URL="file://$UPSTREAM"
export NIBBLE_SRC_DIR="$WORK/data/nibble/src"
unset NIBBLE_REF XDG_DATA_HOME

# Runs a command without a controlling terminal where the platform allows
# it (setsid is Linux-only; CI runners have no terminal anyway).
detached() {
    if command -v setsid >/dev/null 2>&1; then setsid -w "$@"; else "$@"; fi
}
# What the installer's stdin should be under `detached`.
if detached bash -c '(exec </dev/tty) 2>/dev/null'; then NO_TTY_STDIN="tty"; else NO_TTY_STDIN="other"; fi
# Runs the installer the way `curl … | bash -s -- ARGS` does, from $WORK/cwd.
piped() {
    mkdir -p "$WORK/cwd"
    (cd "$WORK/cwd" && detached bash -s -- "$@" <"$INSTALLER") >"$WORK/out" 2>&1
}
field() { sed -n "s/^$1=//p" "$RECORD"; }
ONE="curl -fsSL https://raw.githubusercontent.com/adlrocha/nibble/main/install.sh |"
SRC_ENV="NIBBLE_REPO_URL=file://$UPSTREAM NIBBLE_SRC_DIR=$NIBBLE_SRC_DIR"

# First run clones main and hands over with the arguments.
piped --rebuild --recover backup.zip || fail "first install: $(cat "$WORK/out")"
[ -f "$NIBBLE_SRC_DIR/.git/nibble-installer-managed" ] || fail "source was not cloned and marked"
[ "$(field version)" = v2 ] || fail "expected main (v2), got $(field version)"
[ "$(field args)" = "--rebuild --recover backup.zip" ] || fail "args: $(field args)"
[ "$(field dir)" = "$NIBBLE_SRC_DIR" ] || fail "ran from $(field dir)"
[ "$(field cwd)" = "$NIBBLE_SRC_DIR" ] || fail "the install ran from $(field cwd), not its checkout"
[ "$(field caller)" = "$WORK/cwd" ] || fail "caller dir: $(field caller)"
[ "$(field stdin)" = "$NO_TTY_STDIN" ] || fail "stdin: $(field stdin), expected $NO_TTY_STDIN"
pass "first run clones main and runs its installer with the arguments"

# The hints repeat the one-command install with the same source.
[ "$(field update)" = "$ONE $SRC_ENV bash" ] || fail "update hint: $(field update)"
[ "$(field rebuild)" = "$ONE $SRC_ENV bash -s -- --rebuild" ] || fail "rebuild hint: $(field rebuild)"
pass "hints name the one-command install with the same source"

# A later run updates the same checkout.
write_stub v3
piped || fail "update: $(cat "$WORK/out")"
[ "$(field version)" = v3 ] || fail "update installed $(field version)"
[ "$(field args)" = "" ] || fail "args: $(field args)"
pass "re-running updates the checkout to the latest main"

# --ref picks a tag, is not passed on, and stays in the hints.
piped --ref v1 --browser || fail "--ref: $(cat "$WORK/out")"
[ "$(field version)" = v1 ] || fail "--ref v1 installed $(field version)"
[ "$(field args)" = "--browser" ] || fail "--ref leaked into args: $(field args)"
[ "$(field update)" = "$ONE $SRC_ENV bash -s -- --ref v1" ] || fail "pinned update hint: $(field update)"
[ "$(field rebuild)" = "$ONE $SRC_ENV bash -s -- --ref v1 --rebuild" ] || fail "pinned rebuild hint: $(field rebuild)"
NIBBLE_REF=v1 piped || fail "NIBBLE_REF: $(cat "$WORK/out")"
[ "$(field version)" = v1 ] || fail "NIBBLE_REF=v1 installed $(field version)"
pass "--ref and NIBBLE_REF pick the branch or tag, and the hints keep it"

# A local edit in the managed checkout doesn't block an update.
echo "local edit" >>"$NIBBLE_SRC_DIR/Cargo.toml"
piped || fail "dirty update: $(cat "$WORK/out")"
[ "$(field version)" = v3 ] || fail "dirty checkout installed $(field version)"
pass "local changes in the managed checkout are overwritten"

# Running from inside a nibble checkout still fetches when piped.
rm -f "$RECORD"
(cd "$ROOT" && detached bash -s <"$INSTALLER") >"$WORK/out" 2>&1 || fail "piped in checkout: $(cat "$WORK/out")"
[ "$(field dir)" = "$NIBBLE_SRC_DIR" ] || fail "piped from a checkout ran $(field dir)"
pass "a pipe fetches even when the current directory is a nibble checkout"

# With a terminal, the installer gets it, so its prompts work.
under_pty() { script -qec "$1" /dev/null; }
script --version >/dev/null 2>&1 || under_pty() { script -q /dev/null bash -c "$1"; }
if under_pty '[ -t 0 ]' >/dev/null 2>&1 </dev/null; then
    rm -f "$RECORD"
    under_pty "bash -s <'$INSTALLER'" >"$WORK/out" 2>&1 </dev/null || fail "pty install: $(cat "$WORK/out")"
    [ "$(field stdin)" = tty ] || fail "the installer did not get the terminal: $(field stdin)"
    pass "the installer reads from the terminal when there is one"
else
    skip "no pseudo-terminal available to test the terminal hand-over"
fi

# Failures are reported and nothing runs.
rm -f "$RECORD"
if piped --ref no-such-ref; then fail "a missing ref succeeded"; fi
grep -q "could not fetch no-such-ref" "$WORK/out" || fail "missing ref message: $(cat "$WORK/out")"
if piped --ref; then fail "--ref without a value succeeded"; fi
grep -q -- "--ref needs a branch or tag" "$WORK/out" || fail "--ref message: $(cat "$WORK/out")"
if piped --ref --rebuild; then fail "--ref took a flag as its value"; fi
grep -q -- "--ref needs a branch or tag" "$WORK/out" || fail "--ref flag message: $(cat "$WORK/out")"
[ ! -e "$RECORD" ] || fail "an installer ran after a failed fetch"
pass "a bad ref fails before anything is installed"

# A directory the installer didn't create is never reset, git or not.
MANAGED="$NIBBLE_SRC_DIR"
export NIBBLE_SRC_DIR="$WORK/mine"
git clone --quiet "$UPSTREAM" "$NIBBLE_SRC_DIR"
git -C "$NIBBLE_SRC_DIR" remote set-url origin https://example.com/my-fork.git
echo "work in progress" >>"$NIBBLE_SRC_DIR/Cargo.toml"
if piped; then fail "an unmanaged clone was updated"; fi
grep -q "was not created by this installer" "$WORK/out" || fail "unmanaged message: $(cat "$WORK/out")"
grep -q "work in progress" "$NIBBLE_SRC_DIR/Cargo.toml" || fail "uncommitted work was lost"
[ "$(git -C "$NIBBLE_SRC_DIR" remote get-url origin)" = https://example.com/my-fork.git ] || fail "origin was rewritten"
rm -rf "$NIBBLE_SRC_DIR" && mkdir -p "$NIBBLE_SRC_DIR"
if piped; then fail "a plain directory was used"; fi
grep -q "was not created by this installer" "$WORK/out" || fail "plain dir message: $(cat "$WORK/out")"
pass "a checkout or directory the installer didn't create is left alone"

rm -rf "$NIBBLE_SRC_DIR"
NIBBLE_REPO_URL="file://$WORK/missing" piped && fail "a missing repository succeeded"
grep -q "could not clone" "$WORK/out" || fail "clone message: $(cat "$WORK/out")"
rm -rf "$NIBBLE_SRC_DIR"
git clone --quiet "$UPSTREAM" "$WORK/not-nibble"
git -C "$WORK/not-nibble" rm --quiet Cargo.toml
git -C "$WORK/not-nibble" -c user.email=t@e -c user.name=t commit --quiet -m "not nibble"
if NIBBLE_REPO_URL="file://$WORK/not-nibble" piped; then fail "a non-nibble repository succeeded"; fi
grep -q "is not a nibble repository" "$WORK/out" || fail "non-nibble message: $(cat "$WORK/out")"
[ ! -e "$RECORD" ] || fail "an installer ran for a bad source"
pass "a missing or non-nibble repository is refused"
export NIBBLE_SRC_DIR="$MANAGED"

# From a checkout, --ref and NIBBLE_REF are refused instead of ignored.
if bash "$INSTALLER" --ref v1 </dev/null >"$WORK/out" 2>&1; then fail "--ref from a checkout succeeded"; fi
grep -q -- "--ref only applies to the one-command install" "$WORK/out" || fail "checkout --ref: $(cat "$WORK/out")"
if NIBBLE_REF=v1 bash "$INSTALLER" </dev/null >"$WORK/out" 2>&1; then fail "NIBBLE_REF from a checkout succeeded"; fi
grep -q "NIBBLE_REF only applies to the one-command install" "$WORK/out" || fail "checkout NIBBLE_REF: $(cat "$WORK/out")"
if NIBBLE_REF=v1 bash "$NIBBLE_SRC_DIR/install.sh" </dev/null >"$WORK/out" 2>&1; then
    fail "a hand-set NIBBLE_REF in the managed checkout succeeded"
fi
grep -q "NIBBLE_REF only applies to the one-command install" "$WORK/out" || fail "managed NIBBLE_REF: $(cat "$WORK/out")"
pass "--ref and NIBBLE_REF from a checkout are refused, the managed one too"

# Run through a symlink, it installs the checkout the link points into
# (shown here by refusing NIBBLE_REF instead of fetching); a copy outside
# any crate is refused.
mkdir -p "$WORK/bin" "$WORK/lonely"
ln -s "$INSTALLER" "$WORK/bin/install.sh"
rm -f "$RECORD"
if (cd "$WORK" && NIBBLE_REF=v1 bash bin/install.sh </dev/null >"$WORK/out" 2>&1); then fail "symlinked run fetched"; fi
grep -q "NIBBLE_REF only applies" "$WORK/out" || fail "symlinked run: $(cat "$WORK/out")"
cp "$INSTALLER" "$WORK/lonely/install.sh"
if bash "$WORK/lonely/install.sh" </dev/null >"$WORK/out" 2>&1; then fail "a copy outside a checkout ran"; fi
grep -q "is not a nibble checkout" "$WORK/out" || fail "lonely copy: $(cat "$WORK/out")"
[ ! -e "$RECORD" ] || fail "a symlinked or stray installer fetched"
pass "a symlinked installer resolves its checkout; a stray copy is refused"

# From a clone, hints name its install.sh, relative only when run from it.
CLONE="$WORK/clone"
rm -rf "$CLONE" && git clone --quiet "$UPSTREAM" "$CLONE"
rm -f "$RECORD"
(cd "$WORK" && bash clone/install.sh </dev/null >"$WORK/out" 2>&1) || fail "clone run: $(cat "$WORK/out")"
[ "$(field update)" = "$CLONE/install.sh" ] || fail "clone hint from elsewhere: $(field update)"
[ "$(field cwd)" = "$CLONE" ] || fail "clone install ran from $(field cwd)"
(cd "$CLONE" && bash ./install.sh </dev/null >"$WORK/out" 2>&1) || fail "clone run: $(cat "$WORK/out")"
[ "$(field rebuild)" = "./install.sh --rebuild" ] || fail "clone hint from inside: $(field rebuild)"
pass "a clone's hints name its own install.sh"

# Exercise the installer's real skill-copy function in an isolated HOME.
awk '/^install_skill\(\) \{/ { copying=1 } copying { print } copying && /^}/ { exit }' "$INSTALLER" >"$WORK/install-skill.sh"
mkdir -p "$WORK/skill-source/example/references" "$WORK/skill-dest"
printf 'version 1\n' >"$WORK/skill-source/example/SKILL.md"
printf 'reference\n' >"$WORK/skill-source/example/references/guide.md"
(
    # Used indirectly by the extracted installer function.
    # shellcheck disable=SC2329
    ok() { :; }
    # This file is generated from install.sh above.
    # shellcheck disable=SC1091
    source "$WORK/install-skill.sh"
    install_skill "$WORK/skill-source/example/" "$WORK/skill-dest"
    [ -f "$WORK/skill-dest/example/references/guide.md" ] || fail "install omitted a reference"
    printf 'version 2\n' >"$WORK/skill-source/example/SKILL.md"
    rm "$WORK/skill-source/example/references/guide.md"
    install_skill "$WORK/skill-source/example/" "$WORK/skill-dest"
    grep -q 'version 2' "$WORK/skill-dest/example/SKILL.md" || fail "install did not upgrade skill"
    [ ! -e "$WORK/skill-dest/example/references/guide.md" ] || fail "install left an old reference"
)
pass "install refreshes complete skill directories"

# vert comes from its own installer, here a stub that curl "downloads". A failure is reported and never ends the install.
awk '/^install_vert\(\) \{/ { copying=1 } copying { print } copying && /^}/ { exit }' "$INSTALLER" >"$WORK/vert.sh"
mkdir -p "$WORK/vert-bin"
cat >"$WORK/vert-bin/curl" <<'STUB'
#!/bin/sh
echo curl >>"$VERT_LOG"
[ "${VERT_CURL:-}" != fail ] || exit 22
cat <<'SCRIPT'
if [ "${VERT_BUILD:-}" = fail ]; then exit 1; fi
mkdir -p "$VERT_BIN_DIR" && echo built >"$VERT_BIN_DIR/vert"
SCRIPT
STUB
chmod +x "$WORK/vert-bin/curl"
vert() {
    : >"$WORK/vert.log"
    # shellcheck disable=SC2016
    VERT_LOG="$WORK/vert.log" BIN_DIR="$1" PATH="$WORK/vert-bin:$PATH" bash -c 'set -euo pipefail
ok() { echo "ok: $1"; }
warn() { echo "warn: $1"; }
source "$1"; install_vert; echo finished' _ "$WORK/vert.sh" 2>&1
}
out=$(vert "$WORK/vert-home") || fail "vert install: $out"
[ "$(cat "$WORK/vert-home/vert")" = built ] || fail "vert was not installed beside nibble: $out"
echo working >"$WORK/vert-home/vert"
for broken in VERT_CURL VERT_BUILD; do
    out=$(export "$broken=fail" && vert "$WORK/vert-home") || fail "$broken aborted the install: $out"
    { grep -q '^warn: .*adlrocha/vert' <<<"$out" && grep -q '^finished$' <<<"$out"; } || fail "$broken was not reported: $out"
    [ "$(cat "$WORK/vert-home/vert")" = working ] || fail "$broken replaced the working vert"
done
out=$(NIBBLE_SKIP_VERT=1 vert "$WORK/vert-skip") || fail "skipping vert: $out"
[ ! -s "$WORK/vert.log" ] || fail "the opt-out still fetched vert"
flag=$(sed -n 's/^ *--no-vert) *\(.*\); shift ;;$/\1/p' "$INSTALLER")
[ "$flag" = NIBBLE_SKIP_VERT=1 ] || fail "--no-vert does not skip vert: $flag"
pass "vert is installed beside nibble, can be skipped, and never ends the install"

# The Pi Roam steps of both scripts, with a stub pi-roam whose server is up.
# ROAM_APPLY=fail: the server refuses the plugin. UNAME=Darwin: on macOS.
# ROAM_SYSTEMD=unavailable: no user manager. ROAM_SERVICE=fail and
# ROAM_LINGER=fail: boot setup is refused without aborting the install.
{
    awk '/^install_roam_boot_service\(\) \{/ { copying=1 } copying { print } copying && /^}/ { exit }' "$INSTALLER"
    awk '/^install_roam_plugin\(\) \{/ { copying=1 } copying { print } copying && /^}/ { exit }' "$INSTALLER"
    awk '/^remove_roam_boot_service\(\) \{/ { copying=1 } copying { print } copying && /^}/ { exit }' "$ROOT/uninstall.sh"
    awk '/^remove_roam_plugin\(\) \{/ { copying=1 } copying { print } copying && /^}/ { exit }' "$ROOT/uninstall.sh"
} >"$WORK/roam.sh"
mkdir -p "$WORK/roam-bin"
cat >"$WORK/roam-bin/pi-roam" <<'STUB'
#!/bin/sh
echo "$1" >>"$ROAM_LOG"
if [ "$1" = apply ] && [ "${ROAM_APPLY:-}" = fail ]; then exit 1; fi
if [ "$1" = status ] && [ "${ROAM_STATUS:-}" = fail ]; then exit 1; fi
if [ "$1" = --version ]; then echo "${ROAM_VERSION:-}"; fi
exit 0
STUB
cat >"$WORK/roam-bin/uname" <<'STUB'
#!/bin/sh
echo "${UNAME:-Linux}"
STUB
cat >"$WORK/roam-bin/npm" <<'STUB'
#!/bin/sh
printf '%s\n' "$*" >>"$ROAM_NPM_LOG"
[ "${ROAM_NPM:-}" != fail ]
STUB
cat >"$WORK/roam-bin/systemctl" <<'STUB'
#!/bin/sh
printf '%s\n' "$*" >>"$ROAM_SYSTEMCTL_LOG"
if [ "$*" = '--user show-environment' ] && [ "${ROAM_SYSTEMD:-}" = unavailable ]; then exit 1; fi
if [ "$*" = '--user enable --now pi-roam.service' ] && [ "${ROAM_SERVICE:-}" = fail ]; then exit 1; fi
exit 0
STUB
cat >"$WORK/roam-bin/loginctl" <<'STUB'
#!/bin/sh
printf '%s\n' "$*" >>"$ROAM_LOGINCTL_LOG"
[ "${ROAM_LINGER:-}" != fail ]
STUB
chmod +x "$WORK/roam-bin/pi-roam" "$WORK/roam-bin/uname" "$WORK/roam-bin/npm" \
    "$WORK/roam-bin/systemctl" "$WORK/roam-bin/loginctl"
# Runs function $1 with $2 as HOME, under the scripts' own shell options.
roam() {
    mkdir -p "$2"
    # shellcheck disable=SC2016
    ROAM_LOG="$WORK/roam.log" ROAM_NPM_LOG="$WORK/npm.log" ROAM_SYSTEMCTL_LOG="$WORK/roam-systemctl.log" \
        ROAM_LOGINCTL_LOG="$WORK/roam-loginctl.log" REPO_DIR="$ROOT" HOME="$2" NIBBLE_SKILLS_DIR="$2/.nibble/skills" \
        PATH="${ROAM_PATH:-$WORK/roam-bin:$PATH}" bash -c 'set -euo pipefail
ok() { echo "ok: $1"; }
warn() { echo "warn: $1"; }
source "$1"; "$2"; echo finished' _ "$WORK/roam.sh" "$1" 2>&1
}
unset XDG_CONFIG_HOME
RHOME="$WORK/roam-home"
: >"$WORK/roam.log"
out=$(roam install_roam_plugin "$RHOME") || fail "roam install: $out"
[ -f "$RHOME/.config/pi/plugins/nibble-sessions/plugin.json" ] || fail "the Pi Roam sessions plugin was not installed: $out"
[ -f "$RHOME/.config/pi/plugins/nibble-sessions/package.json" ] || fail "the plugin loop replaced the staged sessions plugin: $out"
# With its lockfile, Pi Roam would answer every later change of package.json with "needs install".
[ ! -e "$RHOME/.config/pi/plugins/nibble-sessions/package-lock.json" ] || fail "the sessions plugin was installed with its lockfile"
[ -f "$RHOME/.config/pi/plugins/chat-unread/plugin.json" ] || fail "the Pi Roam unread plugin was not installed: $out"
[ ! -e "$RHOME/.config/pi/plugins/chat-unread/node_modules" ] || fail "the unread plugin's development dependencies were installed"
[ "$(readlink "$RHOME/.config/pi/skills")" = "$RHOME/.nibble/skills" ] || fail "Pi Roam's skills link: $out"
grep -q '^apply$' "$WORK/roam.log" || fail "the running Pi Roam was not told"
unit="$RHOME/.config/systemd/user/pi-roam.service"
[ -f "$unit" ] || fail "Pi Roam has no boot service: $out"
grep -qFx "ExecStart=\"$WORK/roam-bin/pi-roam\" start" "$unit" || fail "the boot service does not start Pi Roam"
grep -qFx 'WantedBy=default.target' "$unit" || fail "the boot service is not wanted by the user session"
grep -qFx -- '--user enable --now pi-roam.service' "$WORK/roam-systemctl.log" || fail "the boot service was not enabled: $out"
grep -qFx "enable-linger ${USER:-$(id -un)}" "$WORK/roam-loginctl.log" || fail "Pi Roam still needs a login after boot: $out"
for plugin_src in "$ROOT"/pi-roam/*/plugin; do
    plugin_name="$(basename "$(dirname "$plugin_src")")"
    [ -f "$RHOME/.config/pi/plugins/$plugin_name/plugin.json" ] || fail "the Pi Roam plugin $plugin_name was not installed: $out"
    [ ! -e "$RHOME/.config/pi/plugins/$plugin_name/node_modules" ] || fail "the development dependencies of $plugin_name were installed"
done
echo stale >"$RHOME/.config/pi/plugins/chat-unread/stale.ts"
out=$(ROAM_APPLY=fail roam install_roam_plugin "$RHOME") || fail "a refused plugin aborted the install: $out"
grep -q '^warn: .*run: pi-roam apply$' <<<"$out" || fail "a refused plugin was not reported: $out"
[ ! -e "$RHOME/.config/pi/plugins/chat-unread/stale.ts" ] || fail "a stale unread plugin file survived the update"
mkdir -p "$RHOME/.config/pi/plugins/someone-elses"
out=$(roam remove_roam_plugin "$RHOME") || fail "roam uninstall: $out"
[ ! -e "$RHOME/.config/pi/plugins/nibble-sessions" ] || fail "uninstall left the Pi Roam sessions plugin"
[ ! -e "$RHOME/.config/pi/plugins/chat-unread" ] || fail "uninstall left the Pi Roam unread plugin"
for plugin_src in "$ROOT"/pi-roam/*/plugin; do
    plugin_name="$(basename "$(dirname "$plugin_src")")"
    [ ! -e "$RHOME/.config/pi/plugins/$plugin_name" ] || fail "uninstall left the Pi Roam plugin $plugin_name"
done
[ -d "$RHOME/.config/pi/plugins/someone-elses" ] || fail "uninstall removed an unrelated Pi Roam plugin"
[ ! -L "$RHOME/.config/pi/skills" ] || fail "uninstall left Pi Roam's skills link"
out=$(roam remove_roam_boot_service "$RHOME") || fail "Pi Roam boot service uninstall: $out"
[ ! -e "$unit" ] || fail "uninstall left the nibble-managed Pi Roam boot service"
grep -qFx -- '--user disable --now pi-roam.service' "$WORK/roam-systemctl.log" || fail "uninstall did not stop and disable the Pi Roam service"
pass "the Pi Roam plugins, skills link and managed boot service are installed, refreshed, applied and removed"

# A rollback left only a recovery copy: uninstall removes it and reloads the running server.
RHOME="$WORK/roam-uninstall-recovery"
mkdir -p "$RHOME/.config/pi/plugins/.nibble-sessions.replaced.123"
touch "$RHOME/.config/pi/plugins/.nibble-sessions.replaced.123/plugin.json"
: >"$WORK/roam.log"
out=$(roam remove_roam_plugin "$RHOME") || fail "recovery uninstall: $out"
[ ! -e "$RHOME/.config/pi/plugins/.nibble-sessions.replaced.123" ] || fail "uninstall left a recovery copy"
grep -q '^apply$' "$WORK/roam.log" || fail "uninstall did not apply recovery removal"
pass "uninstall removes rollback recovery copies and applies their removal"

mkdir -p "$WORK/roam-own/.config/pi/skills/mine"
out=$(roam install_roam_plugin "$WORK/roam-own" && roam remove_roam_plugin "$WORK/roam-own") || fail "own skills: $out"
[ -d "$WORK/roam-own/.config/pi/skills/mine" ] || fail "the user's own Pi Roam skills were touched"
out=$(XDG_CONFIG_HOME="$WORK/xdg" XDG_DATA_HOME="$WORK/xdg-data\"quote\\slash%spec" XDG_STATE_HOME="$WORK/xdg-state" XDG_CACHE_HOME="$WORK/xdg-cache" \
    roam install_roam_plugin "$WORK/roam-xdg") || fail "roam with XDG: $out"
[ -d "$WORK/xdg/pi/plugins/nibble-sessions" ] || fail "XDG_CONFIG_HOME was ignored: $out"
[ -f "$WORK/xdg/pi/plugins/chat-unread/plugin.json" ] || fail "XDG_CONFIG_HOME was ignored for unread: $out"
for xdg_pair in "XDG_CONFIG_HOME:$WORK/xdg" "XDG_DATA_HOME:$WORK/xdg-data\"quote\\slash%spec" "XDG_STATE_HOME:$WORK/xdg-state" "XDG_CACHE_HOME:$WORK/xdg-cache"; do
    xdg_dir="${xdg_pair%%:*}"
    xdg_value="${xdg_pair#*:}"
    xdg_value="${xdg_value//\\/\\\\}"
    xdg_value="${xdg_value//\"/\\\"}"
    xdg_value="${xdg_value//%/%%}"
    grep -qFx "Environment=\"$xdg_dir=$xdg_value\"" "$WORK/xdg/systemd/user/pi-roam.service" \
        || fail "the boot service lost or misquoted $xdg_dir"
done
out=$(UNAME=Darwin XDG_CONFIG_HOME="$WORK/xdg-mac" roam install_roam_plugin "$WORK/roam-mac") || fail "roam on macOS: $out"
[ -d "$WORK/roam-mac/.config/pi/plugins/nibble-sessions" ] || fail "macOS must not use XDG_CONFIG_HOME: $out"
[ -f "$WORK/roam-mac/.config/pi/plugins/chat-unread/plugin.json" ] || fail "macOS ignored the unread plugin: $out"
[ ! -e "$WORK/roam-mac/.config/systemd/user/pi-roam.service" ] || fail "macOS got a systemd service"
pass "Pi Roam's config folder follows its platform rules, and the user's own skills stay"

# A file where the folder should be fails like a read-only one, for root too.
mkdir -p "$WORK/roam-ro/.config" && touch "$WORK/roam-ro/.config/pi"
out=$(roam install_roam_plugin "$WORK/roam-ro") || fail "an unwritable config folder aborted the install: $out"
{ grep -q '^warn: Could not install the Pi Roam plugin' <<<"$out" && grep -q '^finished$' <<<"$out"; } || fail "unwritable config: $out"
pass "a Pi Roam config folder that can't be written is reported and the install goes on"

# An older Pi Roam is named with its upgrade; the tested version and a newer one are not.
tested="$(node -p 'require(process.argv[1]).devDependencies["@earendil-works/pi-roam"]' "$ROOT/pi-roam/nibble-sessions/package.json")"
out=$(ROAM_VERSION=1.9.0 roam install_roam_plugin "$WORK/roam-old") || fail "an older Pi Roam: $out"
grep -qF "warn: Pi Roam 1.9.0 is older than the $tested nibble's plugins need" <<<"$out" || fail "an older Pi Roam was not reported: $out"
# macOS's sort may not know -V.
mkdir -p "$WORK/roam-mac-bin"
cat >"$WORK/roam-mac-bin/sort" <<'STUB'
#!/bin/sh
echo "sort: invalid option $*" >&2
exit 2
STUB
chmod +x "$WORK/roam-mac-bin/sort"
out=$(UNAME=Darwin ROAM_VERSION=1.9.0 ROAM_PATH="$WORK/roam-mac-bin:$WORK/roam-bin:$PATH" \
    roam install_roam_plugin "$WORK/roam-old-mac") || fail "an older Pi Roam on macOS: $out"
grep -qF "warn: Pi Roam 1.9.0 is older than" <<<"$out" || fail "an older Pi Roam was not reported on macOS: $out"
grep -qF "@earendil-works/pi-roam@$tested" <<<"$out" || fail "an older Pi Roam's upgrade was not named: $out"
for current in "$tested" 99.0.0; do
    out=$(ROAM_VERSION="$current" roam install_roam_plugin "$WORK/roam-current") || fail "Pi Roam $current: $out"
    ! grep -q 'is older than' <<<"$out" || fail "Pi Roam $current was called old: $out"
done
pass "an older Pi Roam is reported with the command that upgrades it"

# A stopped Pi starts after the plugin lands, and an explicit opt-out leaves it alone.
RHOME="$WORK/roam-start"
: >"$WORK/roam.log"
out=$(ROAM_STATUS=fail roam install_roam_plugin "$RHOME") || fail "starting Pi Roam: $out"
grep -q '^$' "$WORK/roam.log" || fail "a stopped Pi Roam was not started: $out"
out=$(NIBBLE_SKIP_PI_ROAM=1 roam install_roam_plugin "$WORK/roam-skip") || fail "skipping Pi Roam: $out"
[ ! -e "$WORK/roam-skip/.config/pi/plugins/nibble-sessions" ] || fail "the opt-out installed the plugin"
flag=$(sed -n 's/^ *--no-pi-roam) \(.*\); shift ;;$/\1/p' "$INSTALLER")
[ "$flag" = NIBBLE_SKIP_PI_ROAM=1 ] || fail "--no-pi-roam does not skip Pi Roam: $flag"
pass "Pi Roam starts when stopped and can be skipped"

# Boot setup refreshes only nibble's unit, preserves device configuration and is best-effort.
RHOME="$WORK/roam-service-preserved"
mkdir -p "$RHOME/.config/systemd/user"
cat >"$RHOME/.config/systemd/user/pi-roam.service" <<'UNIT'
[Service]
ExecStart=/custom/pi-roam start --public-host device.example:8799
UNIT
cp "$RHOME/.config/systemd/user/pi-roam.service" "$WORK/roam-service-before"
out=$(roam install_roam_plugin "$RHOME") || fail "an existing Pi Roam service aborted the install: $out"
cmp -s "$WORK/roam-service-before" "$RHOME/.config/systemd/user/pi-roam.service" \
    || fail "the install replaced device-specific Pi Roam service configuration"
: >"$WORK/roam-systemctl.log"
out=$(roam remove_roam_boot_service "$RHOME") || fail "a device-owned service aborted uninstall: $out"
cmp -s "$WORK/roam-service-before" "$RHOME/.config/systemd/user/pi-roam.service" || fail "uninstall removed a device-owned service"
! grep -q 'disable --now pi-roam.service' "$WORK/roam-systemctl.log" || fail "uninstall disabled a device-owned service"

RHOME="$WORK/roam-service-refresh"
out=$(roam install_roam_plugin "$RHOME") || fail "preparing a managed Pi Roam service: $out"
unit="$RHOME/.config/systemd/user/pi-roam.service"
mkdir -p "$RHOME/.config/systemd/user/pi-roam.service.d"
echo 'Environment=DEVICE_SETTING=kept' >"$RHOME/.config/systemd/user/pi-roam.service.d/device.conf"
sed -i 's|^ExecStart=.*|ExecStart="/old/pi-roam" start|' "$unit"
out=$(roam install_roam_plugin "$RHOME") || fail "refreshing a managed Pi Roam service: $out"
grep -qFx "ExecStart=\"$WORK/roam-bin/pi-roam\" start" "$unit" || fail "a stale nibble-managed service was not refreshed"
! grep -q '/old/pi-roam' "$unit" || fail "the old Pi Roam path survived a managed reinstall"
grep -qFx 'Environment=DEVICE_SETTING=kept' "$RHOME/.config/systemd/user/pi-roam.service.d/device.conf" || fail "a device drop-in was replaced"
out=$(ROAM_SYSTEMD=unavailable roam remove_roam_boot_service "$RHOME") || fail "uninstall without a user manager aborted: $out"
grep -q 'systemctl --user disable --now pi-roam.service' <<<"$out" || fail "uninstall without a user manager gave no manual fix: $out"
[ ! -e "$unit" ] || fail "uninstall without a user manager left the managed unit"
grep -qFx 'Environment=DEVICE_SETTING=kept' "$RHOME/.config/systemd/user/pi-roam.service.d/device.conf" || fail "uninstall removed a device drop-in"

out=$(ROAM_SYSTEMD=unavailable roam install_roam_plugin "$WORK/roam-no-systemd") || fail "no user systemd aborted the install: $out"
[ ! -e "$WORK/roam-no-systemd/.config/systemd/user/pi-roam.service" ] || fail "a service was written without a user manager"
grep -q 'user systemd' <<<"$out" || fail "missing user systemd was silent: $out"
: >"$WORK/roam-systemctl.log"
out=$(ROAM_LINGER=fail roam install_roam_plugin "$WORK/roam-linger-fail") || fail "a lingering failure aborted the install: $out"
grep -q 'loginctl enable-linger' <<<"$out" || fail "a lingering failure did not name its manual fix: $out"
grep -qFx -- '--user enable --now pi-roam.service' "$WORK/roam-systemctl.log" || fail "a lingering failure disabled the service"
out=$(ROAM_SERVICE=fail roam install_roam_plugin "$WORK/roam-service-fail") || fail "a service failure aborted the install: $out"
grep -q 'systemctl --user enable --now pi-roam.service' <<<"$out" || fail "a service failure did not name its manual fix: $out"
! grep -q 'starts at boot without waiting' <<<"$out" || fail "a disabled service claimed to start at boot"

mkdir -p "$WORK/roam space"
ln -s "$WORK/roam-bin/pi-roam" "$WORK/roam space/pi-roam"
out=$(ROAM_PATH="$WORK/roam space:$WORK/roam-bin:$PATH" roam install_roam_plugin "$WORK/roam-space") || fail "a spaced Pi Roam path aborted the install: $out"
grep -qFx "ExecStart=\"$WORK/roam space/pi-roam\" start" "$WORK/roam-space/.config/systemd/user/pi-roam.service" \
    || fail "the Pi Roam executable path was not quoted for systemd"
pass "Pi Roam boot setup refreshes managed units, preserves device configuration and degrades cleanly"

# A machine without the CLI gets the plugin's tested Pi Roam version in ~/.local.
mkdir -p "$WORK/roam-npm-bin"
REAL_NODE="$(command -v node)"
cat >"$WORK/roam-npm-bin/node" <<'STUB'
#!/bin/sh
if [ "$1" = -e ]; then
    echo true
else
    exec "$REAL_NODE" "$@"
fi
STUB
cat >"$WORK/roam-npm-bin/npm" <<'STUB'
#!/bin/sh
printf '%s\n' "$*" >>"$ROAM_NPM_LOG"
prefix=
while [ "$#" -gt 0 ]; do
    if [ "$1" = --prefix ]; then prefix="$2"; shift; fi
    shift
done
mkdir -p "$prefix/bin"
cp "$ROAM_STUB" "$prefix/bin/pi-roam"
chmod +x "$prefix/bin/pi-roam"
STUB
chmod +x "$WORK/roam-npm-bin/node" "$WORK/roam-npm-bin/npm"
ln -s "$WORK/roam-bin/systemctl" "$WORK/roam-npm-bin/systemctl"
ln -s "$WORK/roam-bin/loginctl" "$WORK/roam-npm-bin/loginctl"
: >"$WORK/npm.log"
out=$(ROAM_PATH="$WORK/roam-npm-bin:/usr/bin:/bin" REAL_NODE="$REAL_NODE" ROAM_NPM_LOG="$WORK/npm.log" ROAM_STUB="$WORK/roam-bin/pi-roam" \
    roam install_roam_plugin "$WORK/roam-fresh") || fail "fresh Pi Roam install: $out"
grep -Fq -- "-g --prefix $WORK/roam-fresh/.local @earendil-works/pi-roam@1.12.0" "$WORK/npm.log" \
    || fail "the tested Pi Roam version was not installed: $(cat "$WORK/npm.log")\n$out\nnode=$(node --version)"
grep -Fq -- "--omit=dev --legacy-peer-deps --ignore-scripts --no-audit --no-fund --prefix $WORK/roam-fresh/.config/pi/plugins/.nibble-sessions.install" "$WORK/npm.log" \
    || fail "the plugin's production dependencies were not installed: $(cat "$WORK/npm.log")"
[ -x "$WORK/roam-fresh/.local/bin/pi-roam" ] || fail "the local Pi Roam binary was not installed"
[ -f "$WORK/roam-fresh/.config/pi/plugins/nibble-sessions/package.json" ] || fail "the plugin's dependency manifest was not installed"
pass "a fresh machine gets the tested Pi Roam release in its user prefix"

# A failed production-dependency install never takes the working plugin down.
RHOME="$WORK/roam-preserve"
out=$(roam install_roam_plugin "$RHOME") || fail "preparing the installed plugin: $out"
printf 'working\n' >"$RHOME/.config/pi/plugins/nibble-sessions/keep-me"
out=$(ROAM_NPM=fail roam install_roam_plugin "$RHOME") || fail "a dependency failure aborted the install: $out"
[ "$(cat "$RHOME/.config/pi/plugins/nibble-sessions/keep-me")" = working ] || fail "a failed npm install replaced the working plugin"
[ ! -e "$RHOME/.config/pi/plugins/.nibble-sessions.install" ] || fail "a failed install left staging behind"
mkdir -p "$WORK/roam-no-npm"
ln -s "$WORK/roam-bin/pi-roam" "$WORK/roam-no-npm/pi-roam"
ln -s "$WORK/roam-bin/uname" "$WORK/roam-no-npm/uname"
for tool in bash cp rm mkdir mv node jq; do ln -s "$(command -v "$tool")" "$WORK/roam-no-npm/$tool"; done
out=$(ROAM_PATH="$WORK/roam-no-npm" roam install_roam_plugin "$RHOME") || fail "missing npm aborted the install: $out"
[ "$(cat "$RHOME/.config/pi/plugins/nibble-sessions/keep-me")" = working ] || fail "missing npm replaced the working plugin"
pass "failed or missing npm leaves the previous Pi Roam plugin working"

# Cleanup and rollback failures are reported without aborting or losing the old copy.
mkdir -p "$WORK/roam-fail-bin"
for tool in bash cp mv node uname npm; do ln -s "$(command -v "$tool")" "$WORK/roam-fail-bin/$tool"; done
ln -s "$WORK/roam-bin/pi-roam" "$WORK/roam-fail-bin/pi-roam"
ln -s "$WORK/roam-bin/systemctl" "$WORK/roam-fail-bin/systemctl"
ln -s "$WORK/roam-bin/loginctl" "$WORK/roam-fail-bin/loginctl"
cat >"$WORK/roam-fail-bin/rm" <<'STUB'
#!/bin/sh
count=0
if [ -f "$ROAM_RM_COUNT" ]; then count="$(cat "$ROAM_RM_COUNT")"; fi
count=$((count + 1))
printf '%s\n' "$count" >"$ROAM_RM_COUNT"
if [ "${ROAM_RM_FAIL:-}" = initial ]; then exit 1; fi
if [ "${ROAM_RM_FAIL:-}" = post ] && [ "$count" -gt 1 ]; then
    for path in "$@"; do case "$path" in *.previous) exit 1;; esac; done
fi
if [ "${ROAM_RM_FAIL:-}" = unit ]; then
    for path in "$@"; do case "$path" in *.service.nibble-install) exit 1;; esac; done
fi
exec /bin/rm "$@"
STUB
cat >"$WORK/roam-fail-bin/cat" <<'STUB'
#!/bin/sh
if [ "${ROAM_CAT_FAIL:-}" = unit ]; then exit 1; fi
exec /bin/cat "$@"
STUB
chmod +x "$WORK/roam-fail-bin/rm" "$WORK/roam-fail-bin/cat"
out=$(ROAM_PATH="$WORK/roam-fail-bin:/usr/bin:/bin" ROAM_RM_COUNT="$WORK/rm-count" ROAM_RM_FAIL=initial \
    roam install_roam_plugin "$RHOME") || fail "initial rm failure aborted the install: $out"
[ "$(cat "$RHOME/.config/pi/plugins/nibble-sessions/keep-me")" = working ] || fail "initial rm failure moved the old plugin"
: >"$WORK/rm-count"
out=$(ROAM_PATH="$WORK/roam-fail-bin:/usr/bin:/bin" ROAM_RM_COUNT="$WORK/rm-count" ROAM_RM_FAIL=post \
    roam install_roam_plugin "$RHOME") || fail "post-upgrade rm failure aborted the install: $out"
grep -q 'old copy remains' <<<"$out" || fail "post-upgrade cleanup failure was not reported: $out"
# Both the staged move and the restoration move fail: the old copy stays named for manual recovery.
rm -f "$WORK/roam-fail-bin/mv"
cat >"$WORK/roam-fail-bin/mv" <<'STUB'
#!/bin/sh
case "$1" in
    *.install|*.previous|*.replaced.*) exit 1;;
esac
exec /bin/mv "$@"
STUB
chmod +x "$WORK/roam-fail-bin/mv"
RHOME="$WORK/roam-rollback"
out=$(roam install_roam_plugin "$RHOME") || fail "preparing rollback coverage: $out"
printf 'working\n' >"$RHOME/.config/pi/plugins/nibble-sessions/keep-me"
out=$(ROAM_PATH="$WORK/roam-fail-bin:/usr/bin:/bin" ROAM_RM_COUNT="$WORK/rm-count" \
    roam install_roam_plugin "$RHOME") || fail "rollback failure aborted the install: $out"
find "$RHOME/.config/pi/plugins" -maxdepth 2 -name keep-me | grep -q . || fail "rollback failure lost the previous copy"
grep -q 'previous plugin is preserved' <<<"$out" || fail "rollback failure was not reported: $out"
out=$(ROAM_NPM=fail roam install_roam_plugin "$RHOME") || fail "recovery rerun aborted the install: $out"
if [ ! -f "$RHOME/.config/pi/plugins/nibble-sessions/keep-me" ]; then
    find "$RHOME/.config/pi/plugins" -maxdepth 2 -type f -name keep-me -print
    printf '%s\n' "$out"
    fail "recovery rerun lost the working plugin"
fi
pass "cleanup and rollback failures are best-effort and preserve recovery paths"

rm -f "$WORK/roam-fail-bin/mv"
RHOME="$WORK/roam-unit-write-fail"
out=$(ROAM_PATH="$WORK/roam-fail-bin:/usr/bin:/bin" ROAM_RM_COUNT="$WORK/rm-count" ROAM_CAT_FAIL=unit ROAM_RM_FAIL=unit \
    roam install_roam_plugin "$RHOME") || fail "a unit cleanup failure aborted the install: $out"
grep -q "Could not install Pi Roam's boot service" <<<"$out" || fail "a unit write failure was not reported: $out"
grep -q 'Could not remove temporary Pi Roam unit' <<<"$out" || fail "a temporary unit cleanup failure was not reported: $out"
grep -q '^finished$' <<<"$out" || fail "a unit cleanup failure stopped the install: $out"
pass "Pi Roam unit write and cleanup failures are non-fatal and reported"

# Retiring the nibble agents panel (what installs before the retirement left
# on a machine) stops and removes its timers and binaries, removes the panel
# clone and hands the bar back to the stock widget, and deletes nibble's own
# records and cache entries while keeping what Omarchy's collectors own. The
# function is shared by the install path and sourced-uninstall path. The
# piped pre-upgrade fallback lives inline in uninstall.sh and is tested below.
cp "$ROOT/scripts/retire-agents-panel.sh" "$WORK/retire-agents-panel.sh"
grep -q '^retire_agents_panel() {' "$WORK/retire-agents-panel.sh" || fail "shared retire_agents_panel helper is missing"
awk '/^install_retirement_helper\(\) \{/ { copying=1 } copying { print } copying && /^}/ { exit }' "$INSTALLER" >"$WORK/install-retirement-helper.sh"
grep -q '^install_retirement_helper() {' "$WORK/install-retirement-helper.sh" || fail "install.sh shared-helper installer is missing"
grep -Fq "cp \"\$REPO_DIR/scripts/retire-agents-panel.sh\" \"\$BIN_DIR/nibble-retire-agents-panel.sh\"" "$WORK/install-retirement-helper.sh" \
    || fail "install.sh does not install the shared helper for piped uninstalls"
grep -Fq "source \"\$REPO_DIR/scripts/retire-agents-panel.sh\"" "$INSTALLER" || fail "install.sh does not source the shared helper"
grep -Fq "source \"\$RETIRE_HELPER\"" "$ROOT/uninstall.sh" || fail "uninstall.sh does not source the shared helper"
! grep -q -E 'scripts/agent-usage/|omarchy plugin clone|adlrocha\.agents/\*' "$INSTALLER" || fail "install.sh still installs the agents panel"

# The whole PATH the function runs with: rm, and stubs that only record their
# calls. Bare is a machine without systemd or the omarchy CLI, like macOS.
AGENTS="$WORK/agents"
for dir in "$AGENTS/stubs" "$AGENTS/bare"; do
    mkdir -p "$dir"
    ln -s "$(command -v rm)" "$dir/rm"
done
ln -s "$(command -v mv)" "$AGENTS/stubs/mv"
ln -s "$(command -v cp)" "$AGENTS/stubs/cp"
ln -s "$(command -v rmdir)" "$AGENTS/stubs/rmdir"
mkdir -p "$AGENTS/cp-denied"
cat >"$AGENTS/cp-denied/cp" <<'STUB'
#!/bin/sh
echo "cp: permission denied" >&2
exit 1
STUB
chmod +x "$AGENTS/cp-denied/cp"
# A copy to a read-only destination must be reported without aborting the
# install; the checkout copy remains available for this run.
cp_out=$(WORK="$WORK" ROOT="$ROOT" AGENTS="$AGENTS" bash -c '
set -e
warn() { echo "warn: $1"; }
source "$WORK/install-retirement-helper.sh"
REPO_DIR="$ROOT" BIN_DIR="$AGENTS/unwritable-bin" PATH="$AGENTS/cp-denied" install_retirement_helper
source "$ROOT/scripts/retire-agents-panel.sh"
declare -F retire_agents_panel >/dev/null
') || fail "install helper copy failure aborted: $cp_out"
grep -q '^warn: Could not install .*/nibble-retire-agents-panel.sh; piped uninstalls will use the compatibility cleanup$' <<<"$cp_out" \
    || fail "install helper copy failure was not reported: $cp_out"
pass "install.sh warns and continues when it cannot copy the shared helper"
cat >"$AGENTS/stubs/systemctl" <<'STUB'
#!/bin/sh
# systemctl as the retirement uses it, logging its calls. SYSTEMCTL_STUB=fail:
# no user session to reach.
echo "$*" >>"$SYSTEMCTL_LOG"
[ "${SYSTEMCTL_STUB:-}" != fail ] || exit 1
STUB
cat >"$AGENTS/stubs/omarchy" <<'STUB'
#!/bin/sh
# `omarchy plugin remove <id> --yes` as the real one answers once the clone is
# gone. plain: not on bar; fail: no shell; leaves: reports success but leaves
# the clone behind so the retirement's fallback can be checked.
echo "$*" >>"$OMARCHY_LOG"
[ "${OMARCHY_STUB:-restores}" != fail ] || { echo "omarchy-plugin-remove: no shell running" >&2; exit 1; }
if [ "${OMARCHY_STUB:-restores}" = leaves ]; then
    cp -R "$HOME/.config/omarchy/plugins/$3" "$HOME/.config/omarchy/plugins/.$3.bak" || exit 1
    echo "Removed $3. Backup at: $HOME/.config/omarchy/plugins/.$3.bak"
else
    mv "$HOME/.config/omarchy/plugins/$3" "$HOME/.config/omarchy/plugins/.$3.bak" || exit 1
    echo "Removed $3. Backup at: $HOME/.config/omarchy/plugins/.$3.bak"
fi
[ "${OMARCHY_STUB:-restores}" != restores ] || echo "Restored omarchy.agents."
STUB
chmod +x "$AGENTS/stubs/systemctl" "$AGENTS/stubs/omarchy"
export SYSTEMCTL_LOG="$WORK/systemctl.log" OMARCHY_LOG="$WORK/omarchy.log"

# A machine as installs before the retirement left it: Omarchy's own records
# and cache entries sit next to nibble's.
seed_agents_panel() {
    local home="$1" name
    mkdir -p "$home/.config/systemd/user" "$home/.local/bin" "$home/.config/omarchy/plugins/adlrocha.agents" \
        "$home/.local/state/omarchy/agents/usage" "$home/.cache/omarchy/agent-usage" \
        "$home/.local/state/nibble/market"
    touch "$home/.local/state/nibble/market/market-history.jsonl"
    for name in nibble-agent-usage nibble-market; do
        touch "$home/.config/systemd/user/$name.service" "$home/.config/systemd/user/$name.timer" "$home/.local/bin/$name"
    done
    touch "$home/.local/bin/nibble-retire-agents-panel.sh"
    touch "$home/.config/omarchy/plugins/adlrocha.agents/manifest.json"
    for name in market budget claude codex kimi zai grok opencode; do
        touch "$home/.local/state/omarchy/agents/usage/$name.json"
    done
    for name in kimi zai grok opencode; do touch "$home/.cache/omarchy/agent-usage/$name-limits.json"; done
    touch "$home/.cache/omarchy/agent-usage/opencode-session-id" "$home/.cache/omarchy/agent-usage/market-prices.json" \
        "$home/.cache/omarchy/agent-usage/kimi-limits-1e6f.json" "$home/.cache/omarchy/agent-usage/kimi-scan-387e.json" \
        "$home/.cache/omarchy/agent-usage/zai-limits-1edcbe701e16ff27.json"
}
# Runs the extracted function with $1 as HOME and $2 as the whole PATH; $3 and
# $4, when given, are XDG_STATE_HOME and XDG_CACHE_HOME. Without them the XDG
# variables of the machine running the tests stay out, as uninstall() does.
run_retire() {
    (
        unset XDG_STATE_HOME XDG_CACHE_HOME
        [ -z "${3:-}" ] || export XDG_STATE_HOME="$3"
        [ -z "${4:-}" ] || export XDG_CACHE_HOME="$4"
        # Used indirectly by the sourced function.
        # shellcheck disable=SC2329
        ok() { echo "ok: $1"; }
        # shellcheck disable=SC2329
        warn() { echo "warn: $1"; }
        # Generated from install.sh above.
        # shellcheck disable=SC1091
        source "$WORK/retire-agents-panel.sh"
        HOME="$1" BIN_DIR="$1/.local/bin" SYSTEMD_DIR="$1/.config/systemd/user" PATH="$2" retire_agents_panel
    )
}

# Omarchy's own records and cache entries, which must survive every run.
OMARCHY_RECORDS=(claude codex kimi zai grok opencode)
OMARCHY_CACHE=(kimi-limits-1e6f.json kimi-scan-387e.json zai-limits-1edcbe701e16ff27.json)
# Everything nibble installed, which must be gone after every run.
NIBBLE_LEFTOVERS=(.config/systemd/user/nibble-agent-usage.service .config/systemd/user/nibble-agent-usage.timer \
    .config/systemd/user/nibble-market.service .config/systemd/user/nibble-market.timer \
    .local/bin/nibble-agent-usage .local/bin/nibble-market .config/omarchy/plugins/adlrocha.agents \
    .local/state/omarchy/agents/usage/market.json .local/state/omarchy/agents/usage/budget.json \
    .local/state/nibble/market/market-history.jsonl \
    .cache/omarchy/agent-usage/kimi-limits.json .cache/omarchy/agent-usage/zai-limits.json \
    .cache/omarchy/agent-usage/grok-limits.json .cache/omarchy/agent-usage/opencode-limits.json \
    .cache/omarchy/agent-usage/opencode-session-id .cache/omarchy/agent-usage/market-prices.json)

: >"$WORK/systemctl.log"
: >"$WORK/omarchy.log"
HOME1="$AGENTS/home"
seed_agents_panel "$HOME1"
out=$(run_retire "$HOME1" "$AGENTS/stubs") || fail "retire: $out"
[ -f "$HOME1/.local/bin/nibble-retire-agents-panel.sh" ] || fail "install retirement removed its shared helper"
for path in "${NIBBLE_LEFTOVERS[@]}"; do
    [ ! -e "$HOME1/$path" ] || fail "retire left $path"
done
for record in "${OMARCHY_RECORDS[@]}"; do
    [ -e "$HOME1/.local/state/omarchy/agents/usage/$record.json" ] || fail "retire removed Omarchy's $record.json"
done
for file in "${OMARCHY_CACHE[@]}"; do
    [ -e "$HOME1/.cache/omarchy/agent-usage/$file" ] || fail "retire removed Omarchy's $file"
done
[ "$(cat "$WORK/systemctl.log")" = "$(printf '%s\n' \
    '--user disable --now nibble-agent-usage.timer' '--user stop nibble-agent-usage.service' \
    '--user disable --now nibble-market.timer' '--user stop nibble-market.service' '--user daemon-reload')" ] \
    || fail "systemctl calls: $(cat "$WORK/systemctl.log")"
[ "$(cat "$WORK/omarchy.log")" = "plugin remove adlrocha.agents --yes" ] || fail "omarchy calls: $(cat "$WORK/omarchy.log")"
grep -q 'stock omarchy.agents widget is back on the bar' <<<"$out" || fail "bar message: $out"
[ ! -d "$HOME1/.local/state/nibble/market" ] || fail "retire left nibble's empty market state directory"
[ ! -d "$HOME1/.local/state/nibble" ] || fail "retire left nibble's empty state directory"
pass "retiring the agents panel removes what nibble installed and hands the bar back"

out=$(run_retire "$HOME1" "$AGENTS/stubs") || fail "second retire: $out"
[ -z "$out" ] || fail "a second run said: $out"
[ "$(awk 'END { print NR }' "$WORK/systemctl.log")" = 5 ] || fail "a second run called systemctl again"
[ "$(awk 'END { print NR }' "$WORK/omarchy.log")" = 1 ] || fail "a second run called omarchy again"
mkdir -p "$AGENTS/clean"
out=$(run_retire "$AGENTS/clean" "$AGENTS/stubs") || fail "clean retire: $out"
[ -z "$out" ] || fail "a machine that never had it got: $out"
for dir in .config .local .cache; do
    [ ! -e "$AGENTS/clean/$dir" ] || fail "a clean machine gained $dir"
done
pass "a second run, or a machine that never had it, does nothing"

HOME2="$AGENTS/home-no-shell"
seed_agents_panel "$HOME2"
out=$(OMARCHY_STUB=fail run_retire "$HOME2" "$AGENTS/stubs") || fail "retire without a shell: $out"
[ -d "$HOME2/.config/omarchy/plugins/adlrocha.agents" ] || fail "a failed removal lost the clone"
grep -q '^warn: Could not remove the adlrocha.agents panel clone: omarchy-plugin-remove: no shell running. Run: omarchy plugin remove adlrocha.agents --yes$' <<<"$out" \
    || fail "warning: $out"
[ ! -e "$HOME2/.local/state/omarchy/agents/usage/market.json" ] || fail "a failed removal stopped the rest"
pass "a shell that cannot be reached keeps the clone, says how to remove it, and the rest still goes"

HOME3="$AGENTS/home-off-bar"
seed_agents_panel "$HOME3"
out=$(OMARCHY_STUB=plain run_retire "$HOME3" "$AGENTS/stubs") || fail "retire off the bar: $out"
grep -q '^ok: Removed the adlrocha.agents panel clone$' <<<"$out" || fail "off-bar message: $out"
! grep -q 'back on the bar' <<<"$out" || fail "claimed the bar changed: $out"
[ ! -d "$HOME3/.config/omarchy/plugins/adlrocha.agents" ] || fail "off-bar removal left the clone"
pass "a clone that was not on the bar is removed without claiming the bar changed"

HOME3B="$AGENTS/home-cli-left-clone"
seed_agents_panel "$HOME3B"
out=$(OMARCHY_STUB=leaves run_retire "$HOME3B" "$AGENTS/stubs") || fail "retire with a surviving clone: $out"
[ ! -d "$HOME3B/.config/omarchy/plugins/adlrocha.agents" ] || fail "successful CLI removal left the clone"
[ -d "$HOME3B/.config/omarchy/plugins/.adlrocha.agents.bak" ] || fail "fallback removed or lost the CLI's backup"
grep -q '^ok: Removed leftover ' <<<"$out" || fail "fallback did not report the leftover clone: $out"
pass "a successful omarchy removal that leaves the clone behind is cleaned up without removing its backup"

HOME4="$AGENTS/home-bare"
seed_agents_panel "$HOME4"
out=$(run_retire "$HOME4" "$AGENTS/bare") || fail "retire without systemd or omarchy: $out"
for path in .config/systemd/user/nibble-agent-usage.timer .config/systemd/user/nibble-market.service \
    .local/bin/nibble-market .config/omarchy/plugins/adlrocha.agents .local/state/omarchy/agents/usage/market.json \
    .cache/omarchy/agent-usage/kimi-limits.json; do
    [ ! -e "$HOME4/$path" ] || fail "bare retire left $path"
done
grep -q "^ok: Removed $HOME4/.config/omarchy/plugins/adlrocha.agents$" <<<"$out" || fail "bare message: $out"
pass "without systemd or the omarchy CLI the files still go"

HOME5="$AGENTS/home-xdg"
seed_agents_panel "$HOME5"
rm "$HOME5/.config/systemd/user/nibble-agent-usage.service" "$HOME5/.config/systemd/user/nibble-agent-usage.timer" \
    "$HOME5/.config/systemd/user/nibble-market.service"
mkdir -p "$AGENTS/xdg-state/omarchy/agents/usage" "$AGENTS/xdg-cache/omarchy/agent-usage" \
    "$AGENTS/xdg-state/nibble/market"
touch "$AGENTS/xdg-state/omarchy/agents/usage/market.json" "$AGENTS/xdg-state/omarchy/agents/usage/kimi.json" \
    "$AGENTS/xdg-cache/omarchy/agent-usage/kimi-limits.json" \
    "$AGENTS/xdg-state/nibble/market/market-history.jsonl"
: >"$WORK/systemctl.log"
out=$(run_retire "$HOME5" "$AGENTS/stubs" "$AGENTS/xdg-state" "$AGENTS/xdg-cache") || fail "retire with XDG dirs: $out"
[ ! -e "$AGENTS/xdg-state/omarchy/agents/usage/market.json" ] || fail "XDG market.json stayed"
[ -e "$AGENTS/xdg-state/omarchy/agents/usage/kimi.json" ] || fail "XDG kimi.json went"
[ ! -e "$AGENTS/xdg-cache/omarchy/agent-usage/kimi-limits.json" ] || fail "XDG cache stayed"
[ ! -e "$AGENTS/xdg-state/nibble/market/market-history.jsonl" ] || fail "XDG market history stayed"
[ -e "$HOME5/.local/state/omarchy/agents/usage/market.json" ] || fail "retire ignored XDG_STATE_HOME"
[ -e "$HOME5/.local/state/nibble/market/market-history.jsonl" ] || fail "retire removed default market history while XDG_STATE_HOME was set"
[ "$(cat "$WORK/systemctl.log")" = "$(printf '%s\n' \
    '--user disable --now nibble-market.timer' '--user stop nibble-market.service' '--user daemon-reload')" ] \
    || fail "lone timer systemctl calls: $(cat "$WORK/systemctl.log")"
pass "records and cache follow the XDG dirs, and a lone timer file is enough"

HOME6="$AGENTS/home-service-only"
seed_agents_panel "$HOME6"
rm "$HOME6/.config/systemd/user/nibble-agent-usage.timer"
: >"$WORK/systemctl.log"
out=$(run_retire "$HOME6" "$AGENTS/stubs") || fail "retire with a lone service file: $out"
[ "$(cat "$WORK/systemctl.log")" = "$(printf '%s\n' '--user stop nibble-agent-usage.service' \
    '--user disable --now nibble-market.timer' '--user stop nibble-market.service' '--user daemon-reload')" ] \
    || fail "lone service systemctl calls: $(cat "$WORK/systemctl.log")"
[ ! -e "$HOME6/.config/systemd/user/nibble-agent-usage.service" ] || fail "the lone service file stayed"
pass "a lone service file is stopped and removed without disabling a timer that never existed"

HOME7="$AGENTS/home-no-session"
seed_agents_panel "$HOME7"
: >"$WORK/systemctl.log"
out=$(SYSTEMCTL_STUB=fail run_retire "$HOME7" "$AGENTS/stubs") || fail "retire without a systemd session: $out"
[ "$(grep -c '^warn: ' <<<"$out")" = 2 ] || fail "expected the two timer warnings, got: $out"
for name in nibble-agent-usage nibble-market; do
    grep -q "^warn: Could not stop $name.timer. Run: systemctl --user disable --now $name.timer$" <<<"$out" || fail "timer warning: $out"
done
[ ! -e "$HOME7/.config/systemd/user/nibble-agent-usage.timer" ] || fail "a failed stop kept the unit file"
pass "a timer systemd will not stop is reported with the command to run, and its files still go"

# A directory that refuses writes keeps its files; the rest still goes.
HOME8="$AGENTS/home-locked"
seed_agents_panel "$HOME8"
rm "$HOME8/.local/state/omarchy/agents/usage/budget.json"
chmod a-w "$HOME8/.config/systemd/user" "$HOME8/.local/state/omarchy/agents/usage"
out=$(
    run_retire "$HOME8" "$AGENTS/stubs"
    rc=$?
    chmod u+w "$HOME8/.config/systemd/user" "$HOME8/.local/state/omarchy/agents/usage"
    exit "$rc"
) || fail "retire with locked directories: $out"
[ -e "$HOME8/.config/systemd/user/nibble-agent-usage.service" ] || fail "a read-only directory lost its unit file"
[ -e "$HOME8/.local/state/omarchy/agents/usage/market.json" ] || fail "a read-only directory lost its market record"
[ "$(grep -c '^warn: Could not remove ' <<<"$out")" = 5 ] || fail "expected five removal warnings, got: $out"
! grep -q '^ok: Removed the nibble-' <<<"$out" || fail "claimed a removal that failed: $out"
! grep -q "^ok: Removed $HOME8/.local/state/omarchy/agents/usage/market.json$" <<<"$out" || fail "claimed the market record was removed: $out"
[ ! -e "$HOME8/.local/bin/nibble-agent-usage" ] || fail "a failed removal stopped the rest"
pass "an unremovable unit or record is reported, not claimed, and the install retirement carries on"

# The retired feature is gone from the repository, and what belonged to
# `nibble usage pricing` stayed.
for path in scripts/agent-usage scripts/omarchy docs/agent-subscriptions.md docs/market.md; do
    [ ! -e "$ROOT/$path" ] || fail "$path is still in the repository"
done
! grep -q -E 'nibble-agent-usage|nibble-market|AI subscription dashboard|Market token prices|docs/market\.md|agent-subscriptions' "$ROOT/README.md" \
    || fail "README.md still lists the retired feature"
awk '/^PRICING_DIR=/ { copying=1 } copying { print } copying && /^fi$/ { exit }' "$INSTALLER" >"$WORK/pricing-stub.sh"
grep -q "^ *cat > \"\$PRICING_FILE\" << 'PRICING'$" "$WORK/pricing-stub.sh" || fail "the pricing stub is no longer seeded in install.sh"
seed_pricing() (
    # shellcheck disable=SC2329
    ok() { :; }
    # Generated from install.sh above.
    # shellcheck disable=SC1091
    source "$WORK/pricing-stub.sh"
)
mkdir -p "$AGENTS/pricing-home"
out=$(HOME="$AGENTS/pricing-home" seed_pricing) || fail "pricing stub: $out"
head -n 1 "$AGENTS/pricing-home/.nibble/pricing.toml" | grep -q 'nibble usage pricing overrides' || fail "pricing stub content"
printf 'mine\n' >"$AGENTS/pricing-home/.nibble/pricing.toml"
out=$(HOME="$AGENTS/pricing-home" seed_pricing) || fail "second pricing stub: $out"
[ "$(cat "$AGENTS/pricing-home/.nibble/pricing.toml")" = mine ] || fail "the pricing stub overwrote the user's overrides"
pass "the retired feature is gone from the repository and the pricing stub is still seeded"

# uninstall.sh deletes the managed checkout and nothing else. It runs with a
# throwaway HOME and stubs for the commands that reach system state.
STUBS="$WORK/stubs"
mkdir -p "$STUBS" "$WORK/home"
for cmd in podman nibble; do printf '#!/bin/sh\nexit 0\n' >"$STUBS/$cmd" && chmod +x "$STUBS/$cmd"; done
# systemctl logs its calls, so the retirement's can be checked in order.
cp "$AGENTS/stubs/systemctl" "$STUBS/systemctl"
# omarchy too: `omarchy plugin remove` reaches the running shell over IPC
# whatever HOME it is given, so the real one would change the real bar.
cp "$AGENTS/stubs/omarchy" "$STUBS/omarchy"
: >"$WORK/omarchy.log"
# Runs uninstall.sh ($1, default this repository's) like a user would, with
# UNINSTALL_PATH in place of the stubs plus the caller's PATH when it is set,
# and UNINSTALL_XDG_STATE and UNINSTALL_XDG_CACHE as the XDG dirs when set.
uninstall() {
    local env_args=(-u XDG_DATA_HOME -u XDG_CONFIG_HOME -u XDG_STATE_HOME -u XDG_CACHE_HOME)
    if [ -n "${UNINSTALL_XDG_STATE:-}" ]; then
        env_args=("${env_args[@]}" XDG_STATE_HOME="$UNINSTALL_XDG_STATE" XDG_CACHE_HOME="$UNINSTALL_XDG_CACHE")
    fi
    env "${env_args[@]}" HOME="$WORK/home" PATH="${UNINSTALL_PATH:-$STUBS:$PATH}" \
        bash "${1:-$ROOT/uninstall.sh}" </dev/null >"$WORK/out" 2>&1
}
# The last run's output without its colors.
plain() {
    local esc
    esc=$(printf '\033')
    sed "s/${esc}\\[[0-9;]*m//g" "$WORK/out"
}
# A PATH with everything on the caller's under its own name except what
# matches $2, for machines without some of the commands uninstall.sh calls.
link_path_without() {
    local target="$1" excluded="$2" dir exe name
    mkdir -p "$target"
    IFS=: read -r -a path_dirs <<<"$PATH"
    for dir in "${path_dirs[@]}"; do
        for exe in "$dir"/*; do
            name="${exe##*/}"
            [[ $name =~ $excluded ]] && continue
            if [ -f "$exe" ] && [ -x "$exe" ] && [ ! -e "$target/$name" ]; then
                ln -s "$exe" "$target/$name"
            fi
        done
    done
    return 0
}
# Without the omarchy CLI, with systemd, podman and nibble stubbed; and
# without systemd too, as on a Mac.
NO_OMARCHY="$WORK/path-no-omarchy"
link_path_without "$NO_OMARCHY" '^(omarchy|systemctl|podman|nibble)'
for cmd in systemctl podman nibble; do cp "$STUBS/$cmd" "$NO_OMARCHY/"; done
NO_SYSTEMD="$WORK/path-no-systemd"
link_path_without "$NO_SYSTEMD" '^(omarchy|systemctl|podman|nibble)'
for cmd in podman nibble; do cp "$STUBS/$cmd" "$NO_SYSTEMD/"; done
# Both paths are checked before anything runs on them.
[ "$(PATH="$STUBS:$PATH" command -v omarchy)" = "$STUBS/omarchy" ] || fail "the stubbed PATH does not shadow omarchy"
for dir in "$NO_OMARCHY" "$NO_SYSTEMD"; do
    PATH="$dir" command -v omarchy >/dev/null && fail "$dir still finds omarchy"
    PATH="$dir" command -v rm >/dev/null || fail "$dir lost rm"
done
PATH="$NO_SYSTEMD" command -v systemctl >/dev/null && fail "$NO_SYSTEMD still finds systemctl"
[ -f "$NIBBLE_SRC_DIR/.git/nibble-installer-managed" ] || fail "no managed checkout to uninstall"
# What `nibble cron` leaves behind goes too.
mkdir -p "$WORK/home/.config/nibble" "$WORK/home/.local/state/nibble/cron"
touch "$WORK/home/.config/nibble/cron-secrets.toml" "$WORK/home/.config/nibble/cron.env" \
    "$WORK/home/.local/state/nibble/cron/cron.db"
# So does `nibble session search`'s transcript cache.
mkdir -p "$WORK/home/.cache/nibble"
touch "$WORK/home/.cache/nibble/session-search.json"
# Bundled skills are removed, while unrelated third-party skills remain.
for dir in "$WORK/home/.claude/skills" "$WORK/home/.nibble/skills" "$WORK/home/.pi/agent/skills"; do
    mkdir -p "$dir/inference-optimisation" "$dir/skill-distill" "$dir/third-party"
done
# So does the retired agents panel integration, except what Omarchy's own
# collectors own.
seed_agents_panel "$WORK/home"
# Claude Code hooks, round trip: the installer adds nibble's entries next to
# the user's own, and the uninstaller takes away exactly nibble's.
cat > "$WORK/home/.claude/settings.json" <<'JSON'
{"theme":"dark","hooks":{
  "Stop":[{"hooks":[{"type":"command","command":"my-stop-sound"}]}],
  "PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"my-guard"}]}]}}
JSON
HOME="$WORK/home" bash "$ROOT/scripts/setup-claude-hooks.sh" >/dev/null \
    || fail "setup-claude-hooks.sh before uninstall"
jq -e '[.hooks[][].hooks[].command | select(test("nibble rc "))] | length == 1' \
    "$WORK/home/.claude/settings.json" >/dev/null || fail "no rc hook installed to remove"
: >"$WORK/systemctl.log"
uninstall || fail "uninstall: $(cat "$WORK/out")"
[ "$(jq -c '[.theme, [.hooks[][].hooks[].command], (.hooks | keys)]' "$WORK/home/.claude/settings.json")" \
    = '["dark",["my-stop-sound","my-guard"],["PreToolUse","Stop"]]' ] \
    || fail "uninstall hooks: $(cat "$WORK/home/.claude/settings.json")"
for dir in "$WORK/home/.claude/skills" "$WORK/home/.nibble/skills" "$WORK/home/.pi/agent/skills"; do
    [ ! -e "$dir/inference-optimisation" ] || fail "uninstall left inference-optimisation in $dir"
    [ ! -e "$dir/skill-distill" ] || fail "uninstall left skill-distill in $dir"
    if [ "$dir" != "$WORK/home/.nibble/skills" ]; then
        [ -d "$dir/third-party" ] || fail "uninstall removed an unrelated skill from $dir"
    fi
done
[ ! -e "$WORK/home/.cache/nibble/session-search.json" ] || fail "uninstall left the session search cache"
[ ! -e "$WORK/home/.config/nibble" ] || fail "uninstall left cron's secrets: $(ls -A "$WORK/home/.config/nibble")"
[ ! -e "$WORK/home/.local/state/nibble" ] || fail "uninstall left cron's state"
for path in "${NIBBLE_LEFTOVERS[@]}"; do
    [ ! -e "$WORK/home/$path" ] || fail "uninstall left $path"
done
[ ! -e "$WORK/home/.local/bin/nibble-retire-agents-panel.sh" ] || fail "uninstall left the shared retirement helper"
for record in "${OMARCHY_RECORDS[@]}"; do
    [ -e "$WORK/home/.local/state/omarchy/agents/usage/$record.json" ] || fail "uninstall removed Omarchy's $record.json"
done
for file in "${OMARCHY_CACHE[@]}"; do
    [ -e "$WORK/home/.cache/omarchy/agent-usage/$file" ] || fail "uninstall removed Omarchy's $file"
done
# The retirement is the last thing in uninstall.sh to talk to systemd.
[ "$(tail -n 5 "$WORK/systemctl.log")" = "$(printf '%s\n' \
    '--user disable --now nibble-agent-usage.timer' '--user stop nibble-agent-usage.service' \
    '--user disable --now nibble-market.timer' '--user stop nibble-market.service' '--user daemon-reload')" ] \
    || fail "uninstall systemctl calls: $(tail -n 8 "$WORK/systemctl.log")"
[ -d "$WORK/home/.config/omarchy/plugins/.adlrocha.agents.bak" ] || fail "uninstall did not go through omarchy plugin remove"
[ "$(cat "$WORK/omarchy.log")" = "plugin remove adlrocha.agents --yes" ] || fail "omarchy calls: $(cat "$WORK/omarchy.log")"
grep -q 'stock omarchy.agents widget is back on the bar' "$WORK/out" || fail "bar message: $(cat "$WORK/out")"
[ ! -e "$NIBBLE_SRC_DIR" ] || fail "uninstall left the managed checkout"
[ ! -e "$(dirname "$NIBBLE_SRC_DIR")" ] || fail "uninstall left the empty parent directory"
grep -q "$ROOT/install.sh" "$WORK/out" || fail "a clone's reinstall hint: $(cat "$WORK/out")"
export NIBBLE_SRC_DIR="$WORK/mine"
rm -rf "$NIBBLE_SRC_DIR"
git clone --quiet "$UPSTREAM" "$NIBBLE_SRC_DIR"
uninstall || fail "uninstall with a clone: $(cat "$WORK/out")"
[ -f "$NIBBLE_SRC_DIR/Cargo.toml" ] || fail "uninstall deleted a clone it didn't create"
grep -q "not created by install.sh" "$WORK/out" || fail "keep message: $(cat "$WORK/out")"
pass "uninstall.sh removes the managed checkout and keeps any other"

# Without the omarchy CLI there is no bar to restore: the clone simply goes.
: >"$WORK/omarchy.log"
rm -rf "$WORK/home/.config/omarchy"
seed_agents_panel "$WORK/home"
UNINSTALL_PATH="$NO_OMARCHY" uninstall || fail "uninstall without the omarchy CLI: $(cat "$WORK/out")"
[ ! -s "$WORK/omarchy.log" ] || fail "uninstall reached omarchy without it on the PATH"
[ ! -d "$WORK/home/.config/omarchy/plugins/adlrocha.agents" ] || fail "uninstall without omarchy left the panel clone"
[ ! -d "$WORK/home/.config/omarchy/plugins/.adlrocha.agents.bak" ] || fail "uninstall without omarchy went through omarchy"
grep -qF "Removed $WORK/home/.config/omarchy/plugins/adlrocha.agents" "$WORK/out" || fail "message: $(cat "$WORK/out")"
pass "uninstall.sh removes the panel clone itself when the omarchy CLI is not there"

# With the CLI there but no shell to reach, the clone stays and the message
# says what to run; the rest still goes.
rm -rf "$WORK/home/.config/omarchy"
seed_agents_panel "$WORK/home"
OMARCHY_STUB=fail uninstall || fail "uninstall without a shell: $(cat "$WORK/out")"
out=$(plain)
[ -d "$WORK/home/.config/omarchy/plugins/adlrocha.agents" ] || fail "a failed removal lost the clone"
grep -q 'Could not remove the adlrocha.agents panel clone: omarchy-plugin-remove: no shell running. Run: omarchy plugin remove adlrocha.agents --yes' <<<"$out" \
    || fail "warning: $out"
[ ! -e "$WORK/home/.local/bin/nibble-market" ] || fail "a failed removal stopped the rest"
pass "uninstall.sh keeps the clone when the shell cannot be reached and says what to run"

# A clone that was not on the bar goes without claiming the bar changed.
rm -rf "$WORK/home/.config/omarchy"
seed_agents_panel "$WORK/home"
OMARCHY_STUB=plain uninstall || fail "uninstall off the bar: $(cat "$WORK/out")"
out=$(plain)
grep -q 'Removed the adlrocha.agents panel clone$' <<<"$out" || fail "off-bar message: $out"
! grep -q 'back on the bar' <<<"$out" || fail "claimed the bar changed: $out"
[ ! -d "$WORK/home/.config/omarchy/plugins/adlrocha.agents" ] || fail "off-bar removal left the clone"
pass "uninstall.sh removes a clone that was not on the bar without claiming the bar changed"

# If Omarchy reports success but leaves the clone live, remove only that live
# copy and keep the hidden backup it created.
rm -rf "$WORK/home/.config/omarchy"
seed_agents_panel "$WORK/home"
OMARCHY_STUB=leaves uninstall || fail "uninstall with a surviving clone: $(cat "$WORK/out")"
out=$(plain)
[ ! -d "$WORK/home/.config/omarchy/plugins/adlrocha.agents" ] || fail "successful CLI removal left the clone"
[ -d "$WORK/home/.config/omarchy/plugins/.adlrocha.agents.bak" ] || fail "fallback removed or lost the CLI's backup"
grep -q 'Removed leftover ' <<<"$out" || fail "fallback did not report the leftover clone: $out"
pass "uninstall.sh removes a clone left behind after successful omarchy removal"

# Records and cache follow the XDG dirs, and the default places are left.
rm -rf "$WORK/home/.config/omarchy"
seed_agents_panel "$WORK/home"
mkdir -p "$WORK/xdg-state/omarchy/agents/usage" "$WORK/xdg-cache/omarchy/agent-usage" \
    "$WORK/xdg-state/nibble/market"
touch "$WORK/xdg-state/omarchy/agents/usage/market.json" "$WORK/xdg-state/omarchy/agents/usage/kimi.json" \
    "$WORK/xdg-cache/omarchy/agent-usage/kimi-limits.json" \
    "$WORK/xdg-state/nibble/market/market-history.jsonl"
UNINSTALL_XDG_STATE="$WORK/xdg-state" UNINSTALL_XDG_CACHE="$WORK/xdg-cache" uninstall || fail "uninstall with XDG dirs: $(cat "$WORK/out")"
out=$(plain)
[ ! -e "$WORK/xdg-state/omarchy/agents/usage/market.json" ] || fail "XDG market.json stayed"
[ -e "$WORK/xdg-state/omarchy/agents/usage/kimi.json" ] || fail "XDG kimi.json went"
[ ! -e "$WORK/xdg-cache/omarchy/agent-usage/kimi-limits.json" ] || fail "XDG cache stayed"
[ ! -e "$WORK/xdg-state/nibble/market/market-history.jsonl" ] || fail "XDG market history stayed"
[ -e "$WORK/home/.local/state/omarchy/agents/usage/market.json" ] || fail "uninstall ignored XDG_STATE_HOME"
[ -e "$WORK/home/.local/state/nibble/market/market-history.jsonl" ] || fail "uninstall removed default market history while XDG_STATE_HOME was set"
pass "uninstall.sh follows the XDG dirs for records and cache"

# A lone service file is stopped without disabling a timer that never
# existed, and with everything already gone a later run says nothing about it.
rm -rf "$WORK/home/.config/omarchy" "$WORK/home/.config/systemd" "$WORK/home/.local/bin" \
    "$WORK/home/.local/state/omarchy" "$WORK/home/.cache/omarchy"
seed_agents_panel "$WORK/home"
rm "$WORK/home/.config/systemd/user/nibble-agent-usage.timer" "$WORK/home/.config/systemd/user/nibble-market.timer" \
    "$WORK/home/.config/systemd/user/nibble-market.service"
: >"$WORK/systemctl.log"
uninstall || fail "uninstall with a lone service file: $(cat "$WORK/out")"
out=$(plain)
[ "$(tail -n 2 "$WORK/systemctl.log")" = "$(printf '%s\n' '--user stop nibble-agent-usage.service' '--user daemon-reload')" ] \
    || fail "lone service systemctl calls: $(tail -n 5 "$WORK/systemctl.log")"
! grep -q -E 'nibble-(agent-usage|market)\.timer' "$WORK/systemctl.log" || fail "a timer that never existed was disabled: $(cat "$WORK/systemctl.log")"
[ ! -e "$WORK/home/.config/systemd/user/nibble-agent-usage.service" ] || fail "the lone service file stayed"
: >"$WORK/systemctl.log"
uninstall || fail "second uninstall: $(cat "$WORK/out")"
out=$(plain)
! grep -q -E 'adlrocha\.agents|nibble-agent-usage|nibble-market' <<<"$out" || fail "a second run said: $out"
! grep -q -E 'nibble-agent-usage|nibble-market' "$WORK/systemctl.log" || fail "a second run called systemd again"
pass "uninstall.sh stops a lone service file as is, and a second run leaves the retired panel alone"

# The failure paths too: a directory that refuses writes keeps its files and
# they are reported while the uninstall carries on, as in the installer.
rm -rf "$WORK/home/.config/omarchy" "$WORK/home/.config/systemd"
seed_agents_panel "$WORK/home"
chmod a-w "$WORK/home/.config/systemd/user"
status=0
uninstall || status=$?
chmod u+w "$WORK/home/.config/systemd/user"
[ "$status" = 0 ] || fail "a locked directory aborted the uninstall: $(cat "$WORK/out")"
out=$(plain)
[ -e "$WORK/home/.config/systemd/user/nibble-agent-usage.service" ] || fail "a read-only directory lost its unit file"
[ "$(grep -c "Could not remove $WORK/home/.config/systemd/user/" <<<"$out")" = 4 ] || fail "expected four removal warnings, got: $out"
! grep -q 'Removed the nibble-' <<<"$out" || fail "claimed a removal that failed: $out"
[ ! -e "$WORK/home/.local/bin/nibble-agent-usage" ] || fail "a failed removal stopped the rest"
pass "uninstall.sh reports a leftover it cannot remove and carries on"

# A guarded record removal must also be non-fatal under uninstall's set -e.
rm -rf "$WORK/home/.config/omarchy" "$WORK/home/.config/systemd" \
    "$WORK/home/.local/state/omarchy/agents/usage"
seed_agents_panel "$WORK/home"
rm "$WORK/home/.local/state/omarchy/agents/usage/budget.json"
chmod a-w "$WORK/home/.local/state/omarchy/agents/usage"
status=0
uninstall || status=$?
chmod u+w "$WORK/home/.local/state/omarchy/agents/usage"
[ "$status" = 0 ] || fail "a read-only usage directory aborted uninstall: $(cat "$WORK/out")"
out=$(plain)
[ -e "$WORK/home/.local/state/omarchy/agents/usage/market.json" ] || fail "a read-only directory lost its market record"
grep -q "Could not remove $WORK/home/.local/state/omarchy/agents/usage/market.json" <<<"$out" \
    || fail "uninstall did not report the guarded record removal: $out"
! grep -q "Removed $WORK/home/.local/state/omarchy/agents/usage/market.json" <<<"$out" \
    || fail "uninstall claimed the guarded record was removed: $out"
[ ! -e "$WORK/home/.local/bin/nibble-agent-usage" ] || fail "a guarded record failure stopped the rest"
pass "uninstall.sh reports a guarded record it cannot remove and continues"

# The installed helper itself is also a guarded retirement artifact. If its
# directory is read-only, the uninstaller should report it and still proceed.
rm -rf "$WORK/home/.config/omarchy" "$WORK/home/.config/systemd" "$WORK/home/.local/bin"
seed_agents_panel "$WORK/home"
chmod a-w "$WORK/home/.local/bin"
status=0
uninstall || status=$?
chmod u+w "$WORK/home/.local/bin"
[ "$status" = 0 ] || fail "a read-only bin directory aborted uninstall: $(cat "$WORK/out")"
out=$(plain)
[ -e "$WORK/home/.local/bin/nibble-retire-agents-panel.sh" ] || fail "the read-only directory lost the helper"
grep -q "Could not remove $WORK/home/.local/bin/nibble-retire-agents-panel.sh" <<<"$out" \
    || fail "uninstall did not report the guarded helper removal: $out"
! grep -q "Removed $WORK/home/.local/bin/nibble-retire-agents-panel.sh" <<<"$out" \
    || fail "uninstall claimed the guarded helper was removed: $out"
grep -q 'Removing Claude Code hooks' <<<"$out" || fail "uninstall stopped after the guarded helper removal"
pass "uninstall.sh reports a guarded helper it cannot remove and continues"

# A timer systemd will not stop is reported with the command to run.
rm -rf "$WORK/home/.config/omarchy" "$WORK/home/.config/systemd"
seed_agents_panel "$WORK/home"
SYSTEMCTL_STUB=fail uninstall || fail "uninstall without a systemd session: $(cat "$WORK/out")"
out=$(plain)
[ "$(grep -c 'Could not stop nibble-' <<<"$out")" = 2 ] || fail "expected the two timer warnings, got: $out"
[ ! -e "$WORK/home/.config/systemd/user/nibble-agent-usage.timer" ] || fail "a failed stop kept the unit file"
pass "uninstall.sh reports a timer systemd will not stop, and its files still go"

# Without systemd at all, as on a Mac, the unit files simply go.
rm -rf "$WORK/home/.config/omarchy" "$WORK/home/.config/systemd"
seed_agents_panel "$WORK/home"
UNINSTALL_PATH="$NO_SYSTEMD" uninstall || fail "uninstall without systemd or omarchy: $(cat "$WORK/out")"
out=$(plain)
for path in "${NIBBLE_LEFTOVERS[@]}"; do
    [ ! -e "$WORK/home/$path" ] || fail "uninstall without systemd left $path"
done
! grep -q 'Could not stop' <<<"$out" || fail "warned about a timer with no systemd to stop: $out"
pass "uninstall.sh removes the unit files without systemd, without a word about timers"

# New bundled skill names are discovered even when uninstall is symlinked.
mkdir -p "$WORK/skill-checkout/skills/future-skill" "$WORK/home/.claude/skills/future-skill"
printf '%s\n' '---' >"$WORK/skill-checkout/skills/future-skill/SKILL.md"
cp "$ROOT/uninstall.sh" "$WORK/skill-checkout/uninstall.sh"
ln -s "$WORK/skill-checkout/uninstall.sh" "$WORK/bin/uninstall.sh"
uninstall "$WORK/bin/uninstall.sh" || fail "symlinked uninstall: $(cat "$WORK/out")"
[ ! -e "$WORK/home/.claude/skills/future-skill" ] || fail "symlinked uninstall left a discovered skill"
pass "uninstall discovers bundled skills through a symlink"

# Discovered names are literal, even if they contain whitespace or glob characters.
mkdir -p "$WORK/names-cwd/globZskill" "$WORK/home/.claude/skills/globZskill"
for name in 'odd skill' 'glob*skill'; do
    mkdir -p "$WORK/skill-checkout/skills/$name" "$WORK/home/.claude/skills/$name"
    printf '%s\n' '---' >"$WORK/skill-checkout/skills/$name/SKILL.md"
done
(cd "$WORK/names-cwd" && uninstall "$WORK/bin/uninstall.sh") || fail "uninstall with unusual skill names: $(cat "$WORK/out")"
[ ! -e "$WORK/home/.claude/skills/odd skill" ] || fail "uninstall left a space-containing bundled skill"
[ ! -e "$WORK/home/.claude/skills/glob*skill" ] || fail "uninstall left a glob-containing bundled skill"
[ -d "$WORK/home/.claude/skills/globZskill" ] || fail "uninstall expanded a skill name and removed a third-party skill"
pass "uninstall treats discovered skill names literally"

# A piped uninstaller must not treat the caller's project as its own checkout.
mkdir -p "$WORK/foreign/skills/third-party" "$WORK/home/.claude/skills/third-party" "$WORK/home/.pi/agent/skills/third-party"
printf '%s\n' '---' >"$WORK/foreign/skills/third-party/SKILL.md"
# A piped uninstall has no checkout to discover skills/*/, so it relies on
# the fallback list; nibble-browser must be in it.
for dir in "$WORK/home/.claude/skills" "$WORK/home/.nibble/skills" "$WORK/home/.pi/agent/skills"; do
    mkdir -p "$dir/nibble-browser"
    printf '%s\n' '---' >"$dir/nibble-browser/SKILL.md"
done
cp "$ROOT/scripts/retire-agents-panel.sh" "$WORK/home/.local/bin/nibble-retire-agents-panel.sh"
(cd "$WORK/foreign" && env -u XDG_DATA_HOME -u XDG_CONFIG_HOME -u XDG_STATE_HOME -u XDG_CACHE_HOME \
    HOME="$WORK/home" PATH="$STUBS:$PATH" NIBBLE_SRC_DIR="$WORK/no-checkout" \
    bash -s -- --keep-config <"$ROOT/uninstall.sh" >"$WORK/out" 2>&1) \
    || fail "piped uninstall: $(cat "$WORK/out")"
[ -d "$WORK/home/.claude/skills/third-party" ] || fail "piped uninstall deleted a Claude skill from the caller's project"
[ -d "$WORK/home/.pi/agent/skills/third-party" ] || fail "piped uninstall deleted a Pi skill from the caller's project"
for dir in "$WORK/home/.claude/skills" "$WORK/home/.nibble/skills" "$WORK/home/.pi/agent/skills"; do
    [ ! -e "$dir/nibble-browser" ] || fail "piped uninstall left nibble-browser in $dir"
done
[ ! -e "$WORK/home/.local/bin/nibble-retire-agents-panel.sh" ] || fail "piped uninstall did not run the installed shared helper"
grep -q 'raw.githubusercontent.com/adlrocha/nibble/main/install.sh | bash' "$WORK/out" || fail "piped uninstall reinstall hint"
pass "piped uninstall leaves caller project skills alone"

# A piped uninstaller on an older install may have no shared helper in its
# checkout or bin dir. It still has to retire the panel integration.
seed_agents_panel "$WORK/home"
rm "$WORK/home/.local/bin/nibble-retire-agents-panel.sh"
: >"$WORK/systemctl.log"
: >"$WORK/omarchy.log"
(cd "$WORK/foreign" && env -u XDG_DATA_HOME -u XDG_CONFIG_HOME -u XDG_STATE_HOME -u XDG_CACHE_HOME \
    HOME="$WORK/home" PATH="$STUBS:$PATH" NIBBLE_SRC_DIR="$WORK/no-checkout" \
    bash -s -- --keep-config <"$ROOT/uninstall.sh" >"$WORK/out" 2>&1) \
    || fail "piped legacy uninstall: $(cat "$WORK/out")"
for path in "${NIBBLE_LEFTOVERS[@]}"; do
    [ ! -e "$WORK/home/$path" ] || fail "piped legacy uninstall left $path"
done
for record in "${OMARCHY_RECORDS[@]}"; do
    [ -e "$WORK/home/.local/state/omarchy/agents/usage/$record.json" ] \
        || fail "piped legacy uninstall removed Omarchy's $record.json"
done
for file in "${OMARCHY_CACHE[@]}"; do
    [ -e "$WORK/home/.cache/omarchy/agent-usage/$file" ] \
        || fail "piped legacy uninstall removed Omarchy's $file"
done
[ "$(cat "$WORK/omarchy.log")" = "plugin remove adlrocha.agents --yes" ] || fail "legacy omarchy calls: $(cat "$WORK/omarchy.log")"
pass "a piped uninstaller without the shared helper retires a pre-upgrade integration"

# The same legacy fallback must continue if one of its record files is not
# removable; the warning is not an abort under uninstall.sh's set -e.
rm -rf "$WORK/home/.config/omarchy" "$WORK/home/.config/systemd" \
    "$WORK/home/.local/state/omarchy/agents/usage"
seed_agents_panel "$WORK/home"
rm "$WORK/home/.local/bin/nibble-retire-agents-panel.sh" "$WORK/home/.local/state/omarchy/agents/usage/budget.json"
chmod a-w "$WORK/home/.local/state/omarchy/agents/usage"
status=0
(cd "$WORK/foreign" && env -u XDG_DATA_HOME -u XDG_CONFIG_HOME -u XDG_STATE_HOME -u XDG_CACHE_HOME \
    HOME="$WORK/home" PATH="$STUBS:$PATH" NIBBLE_SRC_DIR="$WORK/no-checkout" \
    bash -s -- --keep-config <"$ROOT/uninstall.sh" >"$WORK/out" 2>&1) || status=$?
chmod u+w "$WORK/home/.local/state/omarchy/agents/usage"
[ "$status" = 0 ] || fail "piped legacy cleanup aborted on a locked record: $(cat "$WORK/out")"
out=$(plain)
[ -e "$WORK/home/.local/state/omarchy/agents/usage/market.json" ] || fail "piped fallback lost the locked market record"
grep -q "Could not remove $WORK/home/.local/state/omarchy/agents/usage/market.json" <<<"$out" \
    || fail "piped fallback did not warn about the locked market record: $out"
[ ! -e "$WORK/home/.local/bin/nibble-agent-usage" ] || fail "piped fallback stopped after the locked record"
pass "the no-helper piped fallback warns on a locked record and keeps cleaning"

# A checkout installed to a custom NIBBLE_SRC_DIR is removed by its own
# uninstall.sh without setting the variable again.
export NIBBLE_SRC_DIR="$WORK/custom/src"
piped || fail "custom install: $(cat "$WORK/out")"
unset NIBBLE_SRC_DIR
uninstall "$WORK/custom/src/uninstall.sh" || fail "custom uninstall: $(cat "$WORK/out")"
[ ! -e "$WORK/custom/src" ] || fail "uninstall left a checkout in a custom NIBBLE_SRC_DIR"
grep -q "raw.githubusercontent.com/adlrocha/nibble/main/install.sh | bash" "$WORK/out" || fail "piped reinstall hint: $(cat "$WORK/out")"
pass "uninstall.sh finds a custom checkout from where it runs"

# Run directly, a managed checkout in a custom place hints at itself.
export NIBBLE_SRC_DIR="$WORK/custom/src"
piped || fail "custom install: $(cat "$WORK/out")"
unset NIBBLE_SRC_DIR NIBBLE_REPO_URL
(cd "$WORK" && bash custom/src/install.sh </dev/null >"$WORK/out" 2>&1) || fail "direct run: $(cat "$WORK/out")"
[ "$(field update)" = "$ONE NIBBLE_REPO_URL=file://$UPSTREAM NIBBLE_SRC_DIR=$WORK/custom/src bash" ] \
    || fail "direct-run hint: $(field update)"
NIBBLE_REPO_URL="file://$UPSTREAM" NIBBLE_SRC_DIR="$WORK/custom/src" piped --ref v1 || fail "pinned: $(cat "$WORK/out")"
(cd "$WORK" && bash custom/src/install.sh </dev/null >"$WORK/out" 2>&1) || fail "pinned direct run: $(cat "$WORK/out")"
[ "$(field rebuild)" = "$ONE NIBBLE_REPO_URL=file://$UPSTREAM NIBBLE_SRC_DIR=$WORK/custom/src bash -s -- --ref v1 --rebuild" ] \
    || fail "pinned direct-run hint: $(field rebuild)"
pass "a managed checkout run directly hints at its own source and location"

echo "all $PASSED install tests passed"
