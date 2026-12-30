#!/usr/bin/env bash
# install-pi-roam.sh — install Pi Roam and nibble's Pi plugins on this machine.
#
# Run from install.sh (its Pi Roam step) or on its own:
#   scripts/install-pi-roam.sh [repo-dir]
#
# What it does, idempotently:
#   1. installs the `pi-roam` CLI with npm (only when it is missing),
#   2. checks `pdftotext` (PDF links in the link inbox) and Node >= 26.15.1,
#   3. syncs pi-roam/plugins/* into Pi Roam's family plugin folder
#      (${XDG_CONFIG_HOME:-~/.config}/pi/plugins, always ~/.config/pi/plugins
#      on macOS), removing stale copies it manages,
#   4. applies the changes on a running Pi (`pi-roam apply`) when there is one.
#
# It never starts or restarts a server, and never touches a Pi's data.
# Env for tests: PI_CONFIG_DIR (overrides the platform rule above), PI_ROAM_NPM (npm binary),
# PI_ROAM_SKIP_CLI=1 (never install the CLI).
set -euo pipefail

REPO_DIR="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
DEFAULT_PI_CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/pi"
[ "$(uname -s)" != Darwin ] || DEFAULT_PI_CONFIG_DIR="$HOME/.config/pi"
PI_CONFIG_DIR="${PI_CONFIG_DIR:-$DEFAULT_PI_CONFIG_DIR}"
PLUGINS_SRC="$REPO_DIR/pi-roam/plugins"
NPM="${PI_ROAM_NPM:-npm}"

step() { echo -e "\n▶ $1"; }
ok()   { echo -e "  ✓ $1"; }
warn() { echo -e "  ! $1"; }

[ -d "$PLUGINS_SRC" ] || { echo "no pi-roam/plugins in $REPO_DIR" >&2; exit 1; }

# Node 26.15.1+: the plugins' TypeScript runs on Node's type stripping.
NODE_VERSION="$(node -p 'process.versions.node' 2>/dev/null || echo 0)"
IFS=. read -r NODE_MAJOR NODE_MINOR NODE_PATCH <<<"$NODE_VERSION"
NODE_MAJOR="${NODE_MAJOR:-0}"
NODE_MINOR="${NODE_MINOR:-0}"
NODE_PATCH="${NODE_PATCH:-0}"
if [ "$NODE_MAJOR" -lt 26 ] || { [ "$NODE_MAJOR" -eq 26 ] && [ "$NODE_MINOR" -lt 15 ]; } || \
    { [ "$NODE_MAJOR" -eq 26 ] && [ "$NODE_MINOR" -eq 15 ] && [ "$NODE_PATCH" -lt 1 ]; }; then
    warn "Node $NODE_VERSION found; Pi Roam plugins need Node 26.15.1 or newer."
fi

# ── 1. The CLI ───────────────────────────────────────────────────────────────
if ! command -v pi-roam >/dev/null 2>&1; then
    if [ "${PI_ROAM_SKIP_CLI:-0}" = "1" ]; then
        warn "pi-roam CLI not found and PI_ROAM_SKIP_CLI=1: skipping its install"
    elif ! command -v "$NPM" >/dev/null 2>&1; then
        warn "npm not found: Pi Roam was not installed; the rest of nibble's install continues"
    else
        # The version every plugin is checked against; tests/pi_roam_install_test.sh keeps them on the same one.
        VERSION="$(sed -n 's/.*"@earendil-works\/pi-roam": "\([0-9][0-9.]*\)".*/\1/p' "$REPO_DIR/roam-plugin/package.json" 2>/dev/null | head -1 || true)"
        step "Installing Pi Roam (@earendil-works/pi-roam@$VERSION)"
        if [ -z "$VERSION" ]; then
            warn "roam-plugin/package.json names no Pi Roam version; Pi Roam was not installed"
        elif "$NPM" install -g "@earendil-works/pi-roam@$VERSION"; then
            ok "pi-roam CLI installed"
        else
            warn "Could not install Pi Roam with npm; the rest of nibble's install continues"
        fi
    fi
else
    ok "pi-roam CLI: $(command -v pi-roam)"
fi

# pdftotext: PDF links' text extraction (poppler).
if command -v pdftotext >/dev/null 2>&1; then
    ok "pdftotext found (PDF links)"
else
    warn "pdftotext not found: PDF links won't be readable until you install poppler (sudo apt install poppler-utils / brew install poppler)."
fi

# ── 2. The plugins ───────────────────────────────────────────────────────────
if ! command -v rsync >/dev/null 2>&1; then
    warn "rsync not found: Pi plugins were not synced; install rsync and run scripts/install-pi-roam.sh again"
    exit 0
fi
step "Installing Pi plugins into $PI_CONFIG_DIR/plugins"
mkdir -p "$PI_CONFIG_DIR/plugins"
for plugin in "$PLUGINS_SRC"/*/; do
    name="$(basename "$plugin")"
    target="$PI_CONFIG_DIR/plugins/$name"
    mkdir -p "$target"
    # Sources only: no node_modules, no test tooling, no build output. --delete
    # removes files of ours that went away; a folder that is not ours (a link
    # for development) is replaced only by a real sync, never followed.
    if [ -L "$target" ]; then
        rm "$target"
        mkdir -p "$target"
    fi
    rsync -a --delete \
        --exclude node_modules --exclude .tools --exclude .git \
        --exclude '*.js' --exclude '*.js.map' \
        "$plugin" "$target/"
    ok "$name → $target"
done

# ── 3. Apply on a running Pi ─────────────────────────────────────────────────
if command -v pi-roam >/dev/null 2>&1; then
    if ! pi-roam status >/dev/null 2>&1; then
        ok "no running Pi to apply to (it loads the plugins at its next start)"
    elif pi-roam apply >/dev/null 2>&1; then
        ok "applied on the running Pi"
    else
        warn "Pi Roam is running but apply failed; run: pi-roam apply"
    fi
fi
