#!/usr/bin/env bash
# browser.sh — CDP browser control for nibble agents.
#
# Uses Chromium launched with --remote-debugging-port=9222 and a persistent
# profile at ~/.nibble/chromium-profile (shared across all sandboxes).
#
# Usage:
#   browser start                      — launch Chromium in debug mode (if not running)
#   browser tabs                       — list open tabs (id, title, url)
#   browser page <id>                  — get text content of a tab
#   browser eval <id> <js>             — run JavaScript in a tab, return result
#   browser click <id> <selector>      — click a CSS selector in a tab
#   browser navigate <id> <url>        — navigate a tab to a URL
#   browser stop                       — kill the debug Chromium instance

set -euo pipefail

CDP_HOST="localhost"
CDP_PORT="9222"
CDP_BASE="http://${CDP_HOST}:${CDP_PORT}"
PROFILE_DIR="$HOME/.nibble/chromium-profile"
CHROMIUM_BIN=""

# ── Helpers ───────────────────────────────────────────────────────────────────

die() { echo "error: $*" >&2; exit 1; }

find_chromium() {
    for bin in chromium chromium-browser google-chrome-stable google-chrome; do
        if command -v "$bin" >/dev/null 2>&1; then
            echo "$bin"
            return
        fi
    done
    die "chromium not found. Install with: sudo apt-get install chromium  (or chromium-browser)"
}

cdp_running() {
    curl -sf "${CDP_BASE}/json/version" >/dev/null 2>&1
}

require_websocat() {
    if ! command -v websocat >/dev/null 2>&1; then
        echo "Installing websocat..." >&2
        local arch
        arch="$(uname -m)"
        local url
        case "$arch" in
            x86_64)  url="https://github.com/vi/websocat/releases/latest/download/websocat.x86_64-unknown-linux-musl" ;;
            aarch64) url="https://github.com/vi/websocat/releases/latest/download/websocat.aarch64-unknown-linux-musl" ;;
            *) die "No prebuilt websocat for $arch — install manually from https://github.com/vi/websocat/releases" ;;
        esac
        mkdir -p "$HOME/.local/bin"
        if ! curl -fsSL "$url" -o "$HOME/.local/bin/websocat"; then
            die "Failed to download websocat for $arch — install it manually from https://github.com/vi/websocat/releases"
        fi
        chmod +x "$HOME/.local/bin/websocat"
        echo "websocat installed to ~/.local/bin/websocat" >&2
    fi
}

# Send a CDP command over WebSocket and return the result.
# Usage: cdp_ws <wsUrl> <json-method> [<json-params>]
# params is JSON; this helper compacts the assembled payload into one line via
# jq -nc, because websocat sends only the first line of a pretty-printed payload.
cdp_ws() {
    local ws_url="$1"
    local method="$2"
    local params="${3:-}"
    require_websocat
    [ -n "$params" ] || params='{}'
    local payload response
    if ! payload=$(jq -nc --arg method "$method" --argjson params "$params" \
        '{id:1, method:$method, params:$params}' 2>/dev/null); then
        echo "error: invalid CDP params for ${method}" >&2
        return 1
    fi
    if ! response=$(printf '%s\n' "$payload" | websocat --no-line -n1 "$ws_url" 2>/dev/null); then
        echo "error: websocat failed for ${method}" >&2
        return 1
    fi
    if [ -z "$response" ]; then
        echo "error: no CDP response for ${method}" >&2
        return 1
    fi
    if ! printf '%s' "$response" | jq -e . >/dev/null 2>&1; then
        echo "error: invalid CDP response for ${method}" >&2
        return 1
    fi
    printf '%s\n' "$response"
}

# Visible text from <body> plus every shadow root. Web apps such as Tuta render
# mail bodies inside a shadow DOM that document.body.innerText omits.
PAGE_TEXT_JS='(() => {
  const textOf = (root) => {
    const parts = [];
    const visit = (node) => {
      if (node.nodeType === 3) { parts.push(node.textContent); return; }
      if (node.nodeType !== 1) return;
      const tag = node.tagName.toLowerCase();
      if (tag === "style" || tag === "script" || tag === "noscript") return;
      const style = window.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return;
      if (typeof node.innerText === "string" && node.innerText.trim()) { parts.push(node.innerText); return; }
      for (const child of node.childNodes) visit(child);
    };
    for (const child of root.childNodes) visit(child);
    return parts.join("\n").trim();
  };
  const chunks = [textOf(document.body)];
  const walk = (root) => {
    const visit = (node) => {
      if (node.nodeType === 3) return;
      if (node.nodeType !== 1) return;
      const tag = node.tagName.toLowerCase();
      if (tag === "style" || tag === "script" || tag === "noscript") return;
      const style = window.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return;
      if (node.shadowRoot) {
        chunks.push(textOf(node.shadowRoot));
        walk(node.shadowRoot);
      }
      for (const child of node.childNodes) visit(child);
    };
    for (const child of root.childNodes) visit(child);
  };
  walk(document.body);
  return chunks.filter((c) => c.trim()).map((c) => c.trim()).join("\n\n").trim();
})()'

# Run Runtime.evaluate and print its value. Prints an error line and returns
# non-zero for a protocol error or a JavaScript exception.
# Usage: cdp_eval <wsUrl> <expression> [fallback]
cdp_eval() {
    local ws_url="$1"
    local expr="$2"
    local fallback="${3:-null}"
    local params result
    params=$(jq -nc --arg expr "$expr" '{expression:$expr,returnByValue:true}')
    result=$(cdp_ws "$ws_url" "Runtime.evaluate" "$params") || return 1
    if ! echo "$result" | jq -e '(.error == null) and (.result.exceptionDetails == null)' >/dev/null; then
        echo "$result" | jq -r 'if .error then "error: \(.error.message // (.error | tostring))" else "error: \(.result.exceptionDetails.exception.description // .result.exceptionDetails.text // "exception")" end' >&2
        return 1
    fi
    echo "$result" | jq -r --arg fallback "$fallback" '( .result.result // {} ) | if has("value") then .value elif (.description) then .description else $fallback end'
}

# Resolve a tab id (numeric index from `browser tabs` or raw CDP targetId).
# Returns the webSocketDebuggerUrl for that tab.
resolve_tab_ws() {
    local id="$1"
    local tabs
    tabs=$(curl -sf "${CDP_BASE}/json" | jq -c '[.[] | select(.type == "page")]')
    local count
    count=$(echo "$tabs" | jq 'length')
    local ws_url

    # Numeric index (1-based from `browser tabs` output)
    if [[ "$id" =~ ^[0-9]+$ ]] && [ "$id" -ge 1 ] && [ "$id" -le "$count" ]; then
        ws_url=$(echo "$tabs" | jq -r ".[$(( id - 1 ))].webSocketDebuggerUrl")
    else
        # Try as raw targetId
        ws_url=$(echo "$tabs" | jq -r --arg id "$id" '.[] | select(.id == $id) | .webSocketDebuggerUrl')
    fi

    [ -n "$ws_url" ] && [ "$ws_url" != "null" ] || die "Tab '$id' not found. Run 'browser tabs' to list available tabs."
    echo "$ws_url"
}

# ── Commands ──────────────────────────────────────────────────────────────────

cmd_start() {
    if cdp_running; then
        echo "Chromium debug session already running on port ${CDP_PORT}."
        return
    fi
    CHROMIUM_BIN="$(find_chromium)"
    mkdir -p "$PROFILE_DIR"
    echo "Starting Chromium with remote debugging on port ${CDP_PORT}..."
    nohup "$CHROMIUM_BIN" \
        --remote-debugging-port="${CDP_PORT}" \
        --user-data-dir="${PROFILE_DIR}" \
        --no-first-run \
        --no-default-browser-check \
        >/dev/null 2>&1 &
    # Wait up to 5s for CDP to become reachable
    local i=0
    while ! cdp_running && [ $i -lt 10 ]; do
        sleep 0.5
        (( i++ )) || true
    done
    cdp_running || die "Chromium started but CDP port not reachable after 5s"
    echo "Chromium ready (pid $!)."
}

cmd_stop() {
    pkill -f "remote-debugging-port=${CDP_PORT}" 2>/dev/null && echo "Chromium debug session stopped." || echo "No debug session found."
}

cmd_tabs() {
    cdp_running || die "Chromium not running in debug mode. Run: browser start"
    local tabs
    tabs=$(curl -sf "${CDP_BASE}/json" | jq -c '[.[] | select(.type == "page")]')
    local count
    count=$(echo "$tabs" | jq 'length')
    if [ "$count" -eq 0 ]; then
        echo "No open tabs."
        return
    fi
    local -a rows=()
    local row num id title url
    while IFS= read -r row; do
        rows+=("$row")
    done < <(echo "$tabs" | jq -r 'to_entries[] | [(.key + 1 | tostring), (.value.id // ""), (.value.title // ""), (.value.url // "")] | join("\u001f")')
    local num_w=3 id_w=2 title_w=5 url_w=3
    for row in "${rows[@]}"; do
        IFS=$'\037' read -r num id title url <<< "$row"
        [ "$num_w" -ge "${#num}" ] || num_w=${#num}
        [ "$id_w" -ge "${#id}" ] || id_w=${#id}
        [ "$title_w" -ge "${#title}" ] || title_w=${#title}
        [ "$url_w" -ge "${#url}" ] || url_w=${#url}
    done
    printf '%-*s  %-*s  %-*s  %-*s\n' "$num_w" NUM "$id_w" ID "$title_w" TITLE "$url_w" URL
    for row in "${rows[@]}"; do
        IFS=$'\037' read -r num id title url <<< "$row"
        printf '%-*s  %-*s  %-*s  %s\n' "$num_w" "$num" "$id_w" "$id" "$title_w" "$title" "$url"
    done
}

cmd_page() {
    local id="${1:-}"
    [ -n "$id" ] || die "Usage: browser page <tab-id>"
    cdp_running || die "Chromium not running in debug mode. Run: browser start"
    local ws_url
    ws_url=$(resolve_tab_ws "$id")
    cdp_eval "$ws_url" "$PAGE_TEXT_JS" "empty"
}

cmd_eval() {
    local id="${1:-}"
    local js="${2:-}"
    [ -n "$id" ] && [ -n "$js" ] || die "Usage: browser eval <tab-id> <javascript>"
    cdp_running || die "Chromium not running in debug mode. Run: browser start"
    local ws_url
    ws_url=$(resolve_tab_ws "$id")
    cdp_eval "$ws_url" "$js"
}

cmd_click() {
    local id="${1:-}"
    local selector="${2:-}"
    [ -n "$id" ] && [ -n "$selector" ] || die "Usage: browser click <tab-id> <css-selector>"
    cdp_running || die "Chromium not running in debug mode. Run: browser start"
    local ws_url js
    ws_url=$(resolve_tab_ws "$id")
    js="document.querySelector($(jq -nc --arg s "$selector" '$s')).click()"
    if ! cdp_eval "$ws_url" "$js" >/dev/null; then
        return 1
    fi
    echo "clicked"
}

cmd_navigate() {
    local id="${1:-}"
    local url="${2:-}"
    [ -n "$id" ] && [ -n "$url" ] || die "Usage: browser navigate <tab-id> <url>"
    cdp_running || die "Chromium not running in debug mode. Run: browser start"
    local ws_url
    ws_url=$(resolve_tab_ws "$id")
    local params result
    params=$(jq -nc --arg url "$url" '{url:$url}')
    result=$(cdp_ws "$ws_url" "Page.navigate" "$params") || return 1
    if echo "$result" | jq -e '.error or .result.errorText' >/dev/null; then
        echo "$result" | jq -r 'if .error then "error: \(.error.message // (.error | tostring))" else "navigate failed: \(.result.errorText)" end' >&2
        return 1
    fi
    echo "$result" | jq -r '"navigated to \(.result.frameId // "unknown frame")"'
}

# ── Dispatch ──────────────────────────────────────────────────────────────────

CMD="${1:-}"
shift || true

case "$CMD" in
    start)    cmd_start ;;
    stop)     cmd_stop ;;
    tabs)     cmd_tabs ;;
    page)     cmd_page "$@" ;;
    eval)     cmd_eval "$@" ;;
    click)    cmd_click "$@" ;;
    navigate) cmd_navigate "$@" ;;
    *)
        echo "Usage: browser <command> [args]"
        echo ""
        echo "Commands:"
        echo "  start                  Launch Chromium in debug mode (if not running)"
        echo "  stop                   Kill the debug Chromium instance"
        echo "  tabs                   List open tabs with numeric IDs"
        echo "  page <id>              Get text content of a tab"
        echo "  eval <id> <js>         Run JavaScript in a tab"
        echo "  click <id> <selector>  Click a CSS selector in a tab"
        echo "  navigate <id> <url>    Navigate a tab to a URL"
        echo ""
        echo "Tab <id> is the NUM column from 'browser tabs' (1-based)."
        exit 1
        ;;
esac
