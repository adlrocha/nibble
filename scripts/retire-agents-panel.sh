#!/bin/bash
# Remove the nibble-owned collectors and panel clone left by earlier installs.
# Callers provide BIN_DIR, SYSTEMD_DIR, ok(), and warn(). Paths default to
# the standard HOME locations when a direct test call omits SYSTEMD_DIR.
retire_agents_remove() {
    local path failed=false
    for path in "$@"; do
        rm -f "$path" 2>/dev/null || { warn "Could not remove $path"; failed=true; }
    done
    [ "$failed" = false ]
}

retire_agents_panel() {
    local name path output removed=false
    local unit_dir="${SYSTEMD_DIR:-$HOME/.config/systemd/user}"
    local usage_dir="${XDG_STATE_HOME:-$HOME/.local/state}/omarchy/agents/usage"
    local cache_dir="${XDG_CACHE_HOME:-$HOME/.cache}/omarchy/agent-usage"
    local market_state_dir="${XDG_STATE_HOME:-$HOME/.local/state}/nibble/market"
    local nibble_state_dir="${XDG_STATE_HOME:-$HOME/.local/state}/nibble"
    local plugin_dir="$HOME/.config/omarchy/plugins/adlrocha.agents"

    # A leftover that will not go is reported, never fatal: an upgrade or
    # uninstall must not stop over it.
    for name in nibble-agent-usage nibble-market; do
        [ -e "$unit_dir/$name.service" ] || [ -e "$unit_dir/$name.timer" ] || continue
        if command -v systemctl >/dev/null 2>&1; then
            if [ -e "$unit_dir/$name.timer" ]; then
                systemctl --user disable --now "$name.timer" 2>/dev/null \
                    || warn "Could not stop $name.timer. Run: systemctl --user disable --now $name.timer"
            fi
            systemctl --user stop "$name.service" 2>/dev/null || true
        fi
        retire_agents_remove "$unit_dir/$name.service" "$unit_dir/$name.timer" && ok "Removed the $name unit files"
        removed=true
    done
    if [ "$removed" = true ] && command -v systemctl >/dev/null 2>&1; then
        systemctl --user daemon-reload 2>/dev/null || true
    fi

    for name in nibble-agent-usage nibble-market; do
        path="$BIN_DIR/$name"
        if [ -f "$path" ]; then
            if retire_agents_remove "$path"; then
                ok "Removed $path"
            fi
        fi
    done

    # `omarchy plugin remove` puts the stock omarchy.agents widget back where
    # the clone sat on the bar and keeps a backup of the clone. Without the
    # omarchy CLI there is no bar to restore.
    if [ -d "$plugin_dir" ]; then
        if command -v omarchy >/dev/null 2>&1; then
            if output=$(omarchy plugin remove adlrocha.agents --yes 2>&1); then
                case $output in
                *"Restored omarchy.agents."*) ok "Removed the adlrocha.agents panel clone; the stock omarchy.agents widget is back on the bar" ;;
                *) ok "Removed the adlrocha.agents panel clone" ;;
                esac
                if [ -e "$plugin_dir" ] || [ -L "$plugin_dir" ]; then
                    if rm -rf "${plugin_dir:?}" 2>/dev/null; then
                        ok "Removed leftover $plugin_dir"
                    else
                        warn "Could not remove leftover $plugin_dir"
                    fi
                fi
            else
                warn "Could not remove the adlrocha.agents panel clone: $output. Run: omarchy plugin remove adlrocha.agents --yes"
            fi
        elif rm -rf "${plugin_dir:?}" 2>/dev/null; then
            ok "Removed $plugin_dir"
        else
            warn "Could not remove $plugin_dir"
        fi
    fi

    # Only the records nibble wrote itself: Omarchy's own collectors rewrite
    # claude.json, kimi.json and the rest on their next refresh.
    for name in market budget; do
        path="$usage_dir/$name.json"
        if [ -f "$path" ]; then
            if retire_agents_remove "$path"; then
                ok "Removed $path"
            fi
        fi
    done
    if [ -f "$market_state_dir/market-history.jsonl" ]; then
        if retire_agents_remove "$market_state_dir/market-history.jsonl"; then
            ok "Removed $market_state_dir/market-history.jsonl"
        fi
    fi
    rmdir "$market_state_dir" 2>/dev/null || true
    rmdir "$nibble_state_dir" 2>/dev/null || true
    retire_agents_remove "$cache_dir/kimi-limits.json" "$cache_dir/zai-limits.json" "$cache_dir/grok-limits.json" \
        "$cache_dir/opencode-limits.json" "$cache_dir/opencode-session-id" "$cache_dir/market-prices.json" || true
}
