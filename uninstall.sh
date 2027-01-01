#!/bin/bash
# uninstall.sh — remove nibble binaries, config, services, and wrappers
#
# Usage:
#   ./uninstall.sh               # remove everything
#   ./uninstall.sh --keep-config  # keep ~/.nibble/ and ~/.claude/ settings
#
# Installed with the one-command install, it is in the source checkout:
#   bash ~/.local/share/nibble/src/uninstall.sh

set -e

BOLD='\033[1m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

BIN_DIR="$HOME/.local/bin"
WRAPPERS_DIR="$HOME/.nibble/wrappers"
SYSTEMD_DIR="$HOME/.config/systemd/user"
CLAUDE_SETTINGS="$HOME/.claude/settings.json"

KEEP_CONFIG=false
for arg in "$@"; do
    case "$arg" in
        --keep-config) KEEP_CONFIG=true ;;
        *) echo "Unknown argument: $arg"; exit 1 ;;
    esac
done

step() { echo -e "\n${BOLD}▶ $1${NC}"; }
ok()   { echo -e "  ${GREEN}✓${NC} $1"; }
warn() { echo -e "  ${YELLOW}!${NC} $1"; }

echo -e "${BOLD}=== Nibble — Uninstall ===${NC}"
echo ""
if [ "$KEEP_CONFIG" = true ]; then
    echo "  --keep-config: keeping ~/.nibble/ and ~/.claude/ settings"
fi
echo ""

# ── 1. Kill running sandboxes (before removing binary) ────────────────────────
step "Checking for running sandboxes"

NIBBLE_BIN="$BIN_DIR/nibble"
if [ ! -x "$NIBBLE_BIN" ]; then
    NIBBLE_BIN="$(command -v nibble 2>/dev/null || true)"
fi

if [ -n "$NIBBLE_BIN" ] && [ -x "$NIBBLE_BIN" ]; then
    "$NIBBLE_BIN" sandbox kill --all 2>/dev/null && ok "Killed running sandboxes" || true
else
    warn "nibble binary not found — cannot kill sandboxes."
    warn "Remove containers manually: podman rm -f \$(podman ps -q --filter name=nibble-)"
fi

# ── 2. Remove podman containers and sandbox image ─────────────────────────────
step "Removing podman containers and sandbox image"

if command -v podman >/dev/null 2>&1; then
    CONTAINERS=$(podman ps -aq --filter name=nibble- 2>/dev/null || true)
    if [ -n "$CONTAINERS" ]; then
        podman rm -f $CONTAINERS 2>/dev/null && ok "Removed nibble containers" || true
    else
        ok "No nibble containers to remove"
    fi

    if podman image exists nibble-sandbox:latest 2>/dev/null; then
        podman rmi nibble-sandbox:latest 2>/dev/null && ok "Removed nibble-sandbox:latest image" \
            || warn "Could not remove nibble-sandbox:latest image (may have child references)"
    else
        ok "No nibble-sandbox image to remove"
    fi
else
    warn "podman not found — skipping container/image cleanup"
fi

# ── 3. Stop services ──────────────────────────────────────────────────────────
step "Stopping services"

for svc in nibble-listener nibble-resume nibble-reset nibble-cleanup nibble-web \
           nibble-usage nibble-rc nibble-cron; do
    if systemctl --user is-active --quiet "$svc.service" 2>/dev/null; then
        systemctl --user stop "$svc.service"
        ok "Stopped $svc.service"
    fi
done
for unit in nibble-usage.timer nibble-cleanup.timer; do
    if systemctl --user is-active --quiet "$unit" 2>/dev/null; then
        systemctl --user stop "$unit"
        ok "Stopped $unit"
    fi
done

# ── 4. Disable and remove systemd services ────────────────────────────────────
step "Removing systemd services"

for svc in nibble-listener nibble-resume nibble-reset nibble-cleanup nibble-web \
           nibble-usage nibble-rc nibble-cron; do
    if [ -f "$SYSTEMD_DIR/$svc.service" ]; then
        systemctl --user disable "$svc.service" 2>/dev/null || true
        rm -f "$SYSTEMD_DIR/$svc.service"
        ok "Removed $svc.service"
    fi
done
for unit in nibble-usage.timer nibble-cleanup.timer; do
    if [ -f "$SYSTEMD_DIR/$unit" ]; then
        systemctl --user disable "$unit" 2>/dev/null || true
        rm -f "$SYSTEMD_DIR/$unit"
        ok "Removed $unit"
    fi
done

if systemctl --user daemon-reload 2>/dev/null; then
    ok "systemd daemon reloaded"
fi

# ── 4b. Remove zellij keybindings (before removing binary) ──────────────────
step "Removing zellij keybindings"

if [ -n "$NIBBLE_BIN" ] && [ -x "$NIBBLE_BIN" ]; then
    "$NIBBLE_BIN" keybinds --uninstall \
        && ok "Removed nibble keybindings from zellij config" \
        || warn "Could not remove them. Delete the '>>> managed by nibble' section from your zellij config (config.kdl, or \$ZELLIJ_CONFIG_FILE)"
    "$NIBBLE_BIN" sidebar --uninstall \
        || warn "Could not retire the old sidebar layout in your zellij layouts directory"
else
    warn "nibble binary not found. Delete the '>>> managed by nibble' section from your zellij config (config.kdl, or \$ZELLIJ_CONFIG_FILE)"
fi

# ── 5. Remove binaries ───────────────────────────────────────────────────────
step "Removing binaries"

for bin in nibble nibble-musl browser; do
    if [ -f "$BIN_DIR/$bin" ]; then
        rm -f "$BIN_DIR/$bin"
        ok "Removed $BIN_DIR/$bin"
    fi
done

# ── 6. Remove wrappers ───────────────────────────────────────────────────────
step "Removing wrappers"

if [ -d "$WRAPPERS_DIR" ]; then
    rm -rf "$WRAPPERS_DIR"
    ok "Removed $WRAPPERS_DIR/"
fi

# ── 7. Remove nibble-installed skills ─────────────────────────────────────────
step "Removing nibble-installed skills"

# Retain known names as a fallback if the source tree is unavailable, and
# discover additional bundled skills from the checkout next to this script.
NIBBLE_SKILLS="engineering git-commit-pr inference-optimisation nibble-memory nibble-pr-review \
nibble-no-ai-slop nibble-browser nibble-sdlc omarchy-migration skill-distill"
SELF="${BASH_SOURCE[0]:-}"
SELF_DIR=""
# A script read from stdin has no checkout; never use the caller's directory.
if [ -n "$SELF" ] && [ -f "$SELF" ]; then
    while [ -L "$SELF" ]; do
        LINK="$(readlink "$SELF")"
        case "$LINK" in
            /*) SELF="$LINK" ;;
            *) SELF="$(dirname "$SELF")/$LINK" ;;
        esac
    done
    SELF_DIR="$(cd "$(dirname "$SELF")" && pwd)"
fi
STALE_SKILLS="factory-pipeline factory-spec factory-verify factory-qa-gate \
factory-lessons fable5-emulation"

remove_skill() {
    local skill="$1" skills_dir
    for skills_dir in "$HOME/.claude/skills" "$HOME/.nibble/skills" "$HOME/.pi/agent/skills"; do
        if [ -d "$skills_dir/$skill" ]; then
            rm -rf "${skills_dir:?}/$skill"
            ok "Removed $skills_dir/$skill"
        fi
    done
}
for skill in $NIBBLE_SKILLS $STALE_SKILLS; do
    remove_skill "$skill"
done
if [ -n "$SELF_DIR" ]; then
    for skill_dir in "$SELF_DIR"/skills/*/; do
        [ -f "$skill_dir/SKILL.md" ] || continue
        remove_skill "$(basename "$skill_dir")"
    done
fi

# ── 7b. Remove nibble-installed pi/omp extensions ─────────────────────────────
step "Removing nibble pi/omp extensions"

for ext_dir in "$HOME/.nibble/extensions" "$HOME/.pi/agent/extensions" "$HOME/.omp/agent/extensions"; do
    [ -d "$ext_dir" ] || continue
    for ext in nibble-memory.ts tok-speed.ts local-llm-autodetect.ts; do
        if [ -f "$ext_dir/$ext" ]; then
            rm -f "$ext_dir/$ext"
            ok "Removed $ext_dir/$ext"
        fi
    done
done

# ── 7c. Remove the Pi Roam plugin ─────────────────────────────────────────────
# The sessions it copied live in ~/.nibble/sessions, which --keep-config keeps.
step "Removing the Pi Roam plugin"

# Only the unit nibble wrote is ours to stop and remove. Device-owned units and
# their drop-ins stay, as does lingering, which other user services may need.
remove_roam_boot_service() {
    local unit="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/pi-roam.service"
    local marker='# Managed by nibble; put device-specific settings in pi-roam.service.d/*.conf.'
    if [ ! -f "$unit" ] || [ -L "$unit" ] || ! grep -qF "$marker" "$unit"; then
        return 0
    fi
    if command -v systemctl &>/dev/null && systemctl --user show-environment &>/dev/null; then
        systemctl --user disable --now pi-roam.service &>/dev/null \
            || warn "Could not stop Pi Roam's boot service; run: systemctl --user disable --now pi-roam.service"
    else
        warn "Could not reach Pi Roam's boot service; run: systemctl --user disable --now pi-roam.service"
    fi
    if rm -f "$unit"; then
        ok "Removed $unit"
    else
        warn "Could not remove $unit"
        return 0
    fi
    if command -v systemctl &>/dev/null && systemctl --user show-environment &>/dev/null; then
        systemctl --user daemon-reload &>/dev/null || warn "Could not reload systemd after removing Pi Roam's service"
    fi
}
remove_roam_boot_service

remove_roam_plugin() {
    # Pi Roam reads XDG_CONFIG_HOME everywhere but on macOS. install.sh has the same rule.
    local config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/pi" plugin staged previous artifact found
    [ "$(uname -s)" != Darwin ] || config_dir="$HOME/.config/pi"
    staged="$config_dir/plugins/.nibble-sessions.install"
    previous="$config_dir/plugins/.nibble-sessions.previous"
    found=0
    for plugin in "$config_dir/plugins/nibble-sessions" "$config_dir/plugins/chat-unread" "$config_dir/plugins/link-inbox" "$config_dir/plugins/quick-archive" "$config_dir/plugins/pull-requests" "$config_dir/plugins/app-shortcuts" "$config_dir/plugins/subscriptions" "$staged" "$previous" "$config_dir/plugins/.nibble-sessions.replaced."*; do
        artifact="$plugin"
        [ -e "$artifact" ] || continue
        found=1
        if rm -rf "$artifact"; then
            ok "Removed $artifact"
        else
            warn "Could not remove $artifact"
        fi
    done
    # A running server keeps removed plugins loaded until it is told, including when only a recovery copy remained.
    if [ "$found" = 1 ] && command -v pi-roam &>/dev/null && pi-roam status &>/dev/null; then
        pi-roam apply >/dev/null || warn "Pi Roam still runs the plugins; run: pi-roam apply"
    fi
    if [ "$(readlink "$HOME/.config/pi/skills" 2>/dev/null)" = "$HOME/.nibble/skills" ]; then
        rm -f "$HOME/.config/pi/skills"
        ok "Removed ~/.config/pi/skills"
    fi
}
remove_roam_plugin

# ── 8. Remove agents panel integration ───────────────────────────────────────
# Until this version nibble fed Omarchy's agents bar panel from its own
# collectors (nibble-agent-usage, nibble-market) and a clone of the panel
# plugin. Omarchy's stock panel shows the same subscriptions, so the bar goes
# back to it. Only nibble's own records go: Omarchy's collectors rewrite
# claude.json, kimi.json and the rest themselves.
step "Removing agents panel integration"

RETIRE_HELPER=""
if [ -n "$SELF_DIR" ] && [ -f "$SELF_DIR/scripts/retire-agents-panel.sh" ]; then
    RETIRE_HELPER="$SELF_DIR/scripts/retire-agents-panel.sh"
elif [ -f "$BIN_DIR/nibble-retire-agents-panel.sh" ]; then
    RETIRE_HELPER="$BIN_DIR/nibble-retire-agents-panel.sh"
else
    RETIRE_SOURCE_DIR="${NIBBLE_SRC_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/nibble/src}"
    if [ -f "$RETIRE_SOURCE_DIR/scripts/retire-agents-panel.sh" ]; then
        RETIRE_HELPER="$RETIRE_SOURCE_DIR/scripts/retire-agents-panel.sh"
    fi
fi
if [ -n "$RETIRE_HELPER" ]; then
    # shellcheck disable=SC1090
    source "$RETIRE_HELPER"
    retire_agents_panel
    if [ -f "$BIN_DIR/nibble-retire-agents-panel.sh" ]; then
        if retire_agents_remove "$BIN_DIR/nibble-retire-agents-panel.sh"; then
            ok "Removed $BIN_DIR/nibble-retire-agents-panel.sh"
        fi
    fi
else
    # A piped uninstaller may be running against a pre-upgrade install whose
    # checkout and bin directory predate the shared helper. Keep a small
    # compatibility path here so it still retires that install.
    warn "Shared retirement helper missing; using the legacy cleanup path"
    retire_agents_legacy_remove() {
        local path failed=false
        for path in "$@"; do
            rm -f "$path" 2>/dev/null || { warn "Could not remove $path"; failed=true; }
        done
        [ "$failed" = false ]
    }

    LEGACY_UNIT_DIR="$SYSTEMD_DIR"
    LEGACY_USAGE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/omarchy/agents/usage"
    LEGACY_CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/omarchy/agent-usage"
    LEGACY_MARKET_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/nibble/market"
    LEGACY_NIBBLE_STATE="${XDG_STATE_HOME:-$HOME/.local/state}/nibble"
    legacy_units=false
    for name in nibble-agent-usage nibble-market; do
        if [ -e "$LEGACY_UNIT_DIR/$name.timer" ] || [ -e "$LEGACY_UNIT_DIR/$name.service" ]; then
            if command -v systemctl >/dev/null 2>&1; then
                if [ -e "$LEGACY_UNIT_DIR/$name.timer" ]; then
                    systemctl --user disable --now "$name.timer" 2>/dev/null \
                        || warn "Could not stop $name.timer. Run: systemctl --user disable --now $name.timer"
                fi
                systemctl --user stop "$name.service" 2>/dev/null || true
            fi
            retire_agents_legacy_remove "$LEGACY_UNIT_DIR/$name.service" "$LEGACY_UNIT_DIR/$name.timer" \
                && ok "Removed the $name unit files"
            legacy_units=true
        fi
        if [ -f "$BIN_DIR/$name" ]; then
            if retire_agents_legacy_remove "$BIN_DIR/$name"; then
                ok "Removed $BIN_DIR/$name"
            fi
        fi
    done
    if [ "$legacy_units" = true ] && command -v systemctl >/dev/null 2>&1; then
        systemctl --user daemon-reload 2>/dev/null || true
    fi

    LEGACY_PLUGIN="$HOME/.config/omarchy/plugins/adlrocha.agents"
    if [ -d "$LEGACY_PLUGIN" ]; then
        if command -v omarchy >/dev/null 2>&1; then
            if output=$(omarchy plugin remove adlrocha.agents --yes 2>&1); then
                case $output in
                *"Restored omarchy.agents."*) ok "Removed the adlrocha.agents panel clone; the stock omarchy.agents widget is back on the bar" ;;
                *) ok "Removed the adlrocha.agents panel clone" ;;
                esac
                if [ -e "$LEGACY_PLUGIN" ] || [ -L "$LEGACY_PLUGIN" ]; then
                    if rm -rf "${LEGACY_PLUGIN:?}" 2>/dev/null; then
                        ok "Removed leftover $LEGACY_PLUGIN"
                    else
                        warn "Could not remove leftover $LEGACY_PLUGIN"
                    fi
                fi
            else
                warn "Could not remove the adlrocha.agents panel clone: $output. Run: omarchy plugin remove adlrocha.agents --yes"
            fi
        elif rm -rf "${LEGACY_PLUGIN:?}" 2>/dev/null; then
            ok "Removed $LEGACY_PLUGIN"
        else
            warn "Could not remove $LEGACY_PLUGIN"
        fi
    fi

    for record in market budget; do
        if [ -f "$LEGACY_USAGE_DIR/$record.json" ]; then
            if retire_agents_legacy_remove "$LEGACY_USAGE_DIR/$record.json"; then
                ok "Removed $LEGACY_USAGE_DIR/$record.json"
            fi
        fi
    done
    if [ -f "$LEGACY_MARKET_DIR/market-history.jsonl" ]; then
        if retire_agents_legacy_remove "$LEGACY_MARKET_DIR/market-history.jsonl"; then
            ok "Removed $LEGACY_MARKET_DIR/market-history.jsonl"
        fi
    fi
    rmdir "$LEGACY_MARKET_DIR" 2>/dev/null || true
    rmdir "$LEGACY_NIBBLE_STATE" 2>/dev/null || true
    retire_agents_legacy_remove "$LEGACY_CACHE_DIR/kimi-limits.json" "$LEGACY_CACHE_DIR/zai-limits.json" \
        "$LEGACY_CACHE_DIR/grok-limits.json" "$LEGACY_CACHE_DIR/opencode-limits.json" \
        "$LEGACY_CACHE_DIR/opencode-session-id" "$LEGACY_CACHE_DIR/market-prices.json" || true
fi

# ── 9. Remove Claude Code hooks ──────────────────────────────────────────────
step "Removing Claude Code hooks"

if [ -f "$CLAUDE_SETTINGS" ] && command -v jq >/dev/null 2>&1; then
    if grep -Eq 'AGENT_TASK_ID|nibble rc ' "$CLAUDE_SETTINGS" 2>/dev/null; then
        # Only nibble's entries, as scripts/setup-claude-hooks.sh tells them
        # apart (AGENT_TASK_ID or `nibble rc `); the user's own hooks stay.
        jq '
          def nibbles: (.command? // "") | tostring | test("AGENT_TASK_ID|nibble rc |nibble roam-ask");
          def keep: if type == "object" and (.hooks | type) == "array"
                    then (.hooks |= map(select(nibbles | not))) | select(.hooks != [])
                    else . end;
          if (.hooks | type) == "object" then
            .hooks |= (with_entries(.value |= (if type == "array" then map(keep) else . end))
                       | with_entries(select(.value != [])))
            | if .hooks == {} then del(.hooks) else . end
          else . end
        ' "$CLAUDE_SETTINGS" > "$CLAUDE_SETTINGS.tmp" \
            && mv "$CLAUDE_SETTINGS.tmp" "$CLAUDE_SETTINGS"
        ok "Removed nibble hooks from $CLAUDE_SETTINGS"
    else
        ok "No nibble hooks found in $CLAUDE_SETTINGS"
    fi
fi

# Slash commands install.sh copied from claude-commands/ (all nibble-*.md).
for dest in "$HOME"/.claude/commands/nibble-*.md; do
    [ -f "$dest" ] || continue
    rm -f "$dest" && ok "Removed Claude command /$(basename "$dest" .md)"
done

# ── 9. Remove config and data ────────────────────────────────────────────────
step "Removing config and data"

if [ "$KEEP_CONFIG" = false ]; then
    NIBBLE_DIR="$HOME/.nibble"
    if [ -d "$NIBBLE_DIR" ]; then
        rm -rf "$NIBBLE_DIR"
        ok "Removed $NIBBLE_DIR/"
    fi
    # Slack credentials from `nibble rc setup` (kept outside ~/.nibble so
    # sandboxes cannot read them).
    RC_SECRETS="${XDG_CONFIG_HOME:-$HOME/.config}/nibble/slack.env"
    if [ -f "$RC_SECRETS" ]; then
        rm -f "$RC_SECRETS"
        rmdir "$(dirname "$RC_SECRETS")" 2>/dev/null || true
        ok "Removed $RC_SECRETS"
    fi
    # Its private state (which thread drives which pane).
    RC_STATE="${XDG_STATE_HOME:-$HOME/.local/state}/nibble/rc"
    if [ -d "$RC_STATE" ]; then
        rm -rf "$RC_STATE"
        ok "Removed $RC_STATE/"
    fi
    # `nibble cron`'s per-repo secrets and the daemon's environment file.
    for f in cron-secrets.toml cron.env; do
        CRON_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/nibble/$f"
        if [ -f "$CRON_FILE" ]; then
            rm -f "$CRON_FILE"
            ok "Removed $CRON_FILE"
        fi
    done
    rmdir "${XDG_CONFIG_HOME:-$HOME/.config}/nibble" 2>/dev/null || true
    # Its private state: registered repos, approvals, run reports, daemon log.
    CRON_STATE="${XDG_STATE_HOME:-$HOME/.local/state}/nibble/cron"
    if [ -d "$CRON_STATE" ]; then
        rm -rf "$CRON_STATE"
        ok "Removed $CRON_STATE/"
    fi
    rmdir "${XDG_STATE_HOME:-$HOME/.local/state}/nibble" 2>/dev/null || true
    # `nibble session search`'s transcript text cache (kept outside
    # ~/.nibble so sandboxes cannot read it).
    SEARCH_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/nibble/session-search.json"
    if [ -f "$SEARCH_CACHE" ]; then
        rm -f "$SEARCH_CACHE"
        ok "Removed $SEARCH_CACHE"
    fi
    rmdir "$(dirname "$SEARCH_CACHE")" 2>/dev/null || true
else
    warn "Keeping $HOME/.nibble/, the Slack and cron credentials, their state and the session search cache (--keep-config)"
fi

# ── 9b. Remove the one-command install's source checkout ─────────────────────
# Only a checkout install.sh cloned itself (it carries the marker) is
# deleted; a clone you work in is never touched, even if NIBBLE_SRC_DIR
# points at it. Deleting the checkout this script runs from is fine: bash
# already has the script open.
# The checkout to remove: the one this script is in when install.sh created
# it (so a custom NIBBLE_SRC_DIR is found without setting it again), else
# NIBBLE_SRC_DIR or its default.
# SELF_DIR was resolved before removing skills above.
# Whether this nibble came from the one-command install, for the reinstall
# hint at the end; a clone's own install.sh otherwise.
INSTALLED_BY_PIPE=false
if [ -n "$SELF_DIR" ] && [ -f "$SELF_DIR/.git/nibble-installer-managed" ]; then
    NIBBLE_SRC_DIR="$SELF_DIR"
    INSTALLED_BY_PIPE=true
else
    NIBBLE_SRC_DIR="${NIBBLE_SRC_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/nibble/src}"
fi
if [ -f "$NIBBLE_SRC_DIR/.git/nibble-installer-managed" ]; then
    rm -rf "${NIBBLE_SRC_DIR:?}"
    rmdir "$(dirname "$NIBBLE_SRC_DIR")" 2>/dev/null || true
    ok "Removed the source checkout $NIBBLE_SRC_DIR/"
elif [ -e "$NIBBLE_SRC_DIR" ]; then
    warn "Keeping $NIBBLE_SRC_DIR/ (not created by install.sh)"
fi

# ── 10. Remind about shell aliases ───────────────────────────────────────────
SHELL_RC=""
[ -f "$HOME/.zshrc" ]  && SHELL_RC="$HOME/.zshrc"
[ -f "$HOME/.bashrc" ] && [ -z "$SHELL_RC" ] && SHELL_RC="$HOME/.bashrc"

if [ -n "$SHELL_RC" ]; then
    for agent in claude pi omp; do
        if grep -q "nibble/wrappers/$agent-wrapper" "$SHELL_RC" 2>/dev/null; then
            echo ""
            warn "A shell alias for $agent-wrapper was found in $SHELL_RC."
            warn "Remove it manually and reload your shell."
        fi
    done
fi

echo ""
echo -e "${BOLD}${GREEN}Done!${NC} nibble has been uninstalled."
echo ""
echo "  Reinstall anytime with:"
if [ "$INSTALLED_BY_PIPE" = true ] || [ -z "$SELF_DIR" ]; then
    echo "    curl -fsSL https://raw.githubusercontent.com/adlrocha/nibble/main/install.sh | bash"
else
    echo "    $(printf '%q' "$SELF_DIR/install.sh")"
fi
