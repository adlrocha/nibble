#!/usr/bin/env bash
# install-pi-roam.sh — install Pi Roam and nibble's Pi plugins on this machine.
#
# Run from install.sh (its Pi Roam step) or on its own:
#   scripts/install-pi-roam.sh [repo-dir]
#
# What it does, idempotently:
#   1. installs the `pi-roam` CLI with npm (only when it is missing),
#   2. checks `pdftotext` (PDF links in the link inbox) and Node >= 26,
#   3. syncs pi-roam/plugins/* into ~/.config/pi/plugins/ (the family folder:
#      every Pi of the machine loads them), removing stale copies it manages,
#   4. applies the changes on a running Pi (`pi-roam apply`) when there is one.
#
# It never starts or restarts a server, and never touches a Pi's data.
# Env for tests: PI_CONFIG_DIR (default ~/.config/pi), PI_ROAM_NPM (npm binary),
# PI_ROAM_SKIP_CLI=1 (never install the CLI).
set -euo pipefail

REPO_DIR="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
PI_CONFIG_DIR="${PI_CONFIG_DIR:-$HOME/.config/pi}"
PLUGINS_SRC="$REPO_DIR/pi-roam/plugins"
NPM="${PI_ROAM_NPM:-npm}"

step() { echo -e "\n▶ $1"; }
ok()   { echo -e "  ✓ $1"; }
warn() { echo -e "  ! $1"; }

[ -d "$PLUGINS_SRC" ] || { echo "no pi-roam/plugins in $REPO_DIR" >&2; exit 1; }

# ── 1. The CLI ───────────────────────────────────────────────────────────────
if ! command -v pi-roam >/dev/null 2>&1; then
    if [ "${PI_ROAM_SKIP_CLI:-0}" = "1" ]; then
        warn "pi-roam CLI not found and PI_ROAM_SKIP_CLI=1: skipping its install"
    else
        step "Installing Pi Roam (@earendil-works/pi-roam)"
        "$NPM" install -g @earendil-works/pi-roam
        ok "pi-roam CLI installed"
    fi
else
    ok "pi-roam CLI: $(command -v pi-roam)"
fi

# Node 26+: the plugins' TypeScript runs on Node's type stripping.
NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt 26 ]; then
    warn "Node $NODE_MAJOR found; Pi Roam plugins need Node 26 or newer (nibble installs Node via mise)."
fi

# pdftotext: PDF links' text extraction (poppler).
if command -v pdftotext >/dev/null 2>&1; then
    ok "pdftotext found (PDF links)"
else
    warn "pdftotext not found: PDF links won't be readable until you install poppler (sudo apt install poppler-utils / brew install poppler)."
fi

# ── 2. The plugins ───────────────────────────────────────────────────────────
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
    if pi-roam apply >/dev/null 2>&1; then
        ok "applied on the running Pi"
    else
        ok "no running Pi to apply to (it loads the plugins at its next start)"
    fi
fi
