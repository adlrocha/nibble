#!/bin/bash
# Tests for scripts/setup-claude-hooks.sh: install the hooks into a throwaway
# HOME, run each hook command with a Claude-style JSON payload against a stub
# `nibble` that records its arguments, and check the status it reports.
# Run: bash tests/claude_hooks_test.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

command -v jq >/dev/null || { echo "jq is required"; exit 1; }

export HOME="$WORK/home"
mkdir -p "$HOME" "$WORK/bin"
cat > "$WORK/bin/nibble" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >> "$NIBBLE_CALLS"
EOF
chmod +x "$WORK/bin/nibble"
export PATH="$WORK/bin:$PATH"
export NIBBLE_CALLS="$WORK/calls"

bash "$ROOT/scripts/setup-claude-hooks.sh" >/dev/null
SETTINGS="$HOME/.claude/settings.json"

failures=0
pass() { echo "ok - $1"; }
fail() { echo "not ok - $1"; failures=$((failures + 1)); }

# run_hook EVENT PAYLOAD: run the first hook command of EVENT, return the
# `report status` calls it made.
run_hook() {
    local cmd
    cmd=$(jq -r --arg e "$1" '.hooks[$e][0].hooks[0].command' "$SETTINGS")
    : > "$NIBBLE_CALLS"
    printf '%s' "$2" | env -u AGENT_TASK_ID bash -c "$cmd"
    grep '^report status' "$NIBBLE_CALLS" || true
}

payload() { printf '{"session_id":"s1","tool_name":"%s"}' "$1"; }

check() {
    local name="$1" event="$2" tool="$3" want="$4" got
    got=$(run_hook "$event" "$(payload "$tool")")
    if [ "$got" = "$want" ]; then pass "$name"; else
        fail "$name: want '$want', got '$got'"; fi
}

check "a question waits on you" PreToolUse AskUserQuestion \
    "report status claude-s1 blocked --message Question for you"
check "a plan waits on you" PreToolUse ExitPlanMode \
    "report status claude-s1 blocked --message Plan ready for review"
check "any other tool is work" PreToolUse Bash \
    "report status claude-s1 working"
check "a failed tool clears blocked" PostToolUseFailure Bash \
    "report status claude-s1 working"
check "a permission dialog blocks" PermissionRequest Bash \
    "report status claude-s1 blocked --message Permission required: Bash"
check "a question's permission keeps the question" PermissionRequest AskUserQuestion ""
check "a plan's permission keeps the plan message" PermissionRequest ExitPlanMode ""

# The wrapper's task id wins over the derived one.
cmd=$(jq -r '.hooks.PreToolUse[0].hooks[0].command' "$SETTINGS")
: > "$NIBBLE_CALLS"
payload Bash | AGENT_TASK_ID=wrapped bash -c "$cmd"
if grep -qx 'report status wrapped working' "$NIBBLE_CALLS"; then
    pass "AGENT_TASK_ID is used when set"
else
    fail "AGENT_TASK_ID is used when set: $(cat "$NIBBLE_CALLS")"
fi

if [ "$failures" -gt 0 ]; then
    echo "$failures claude hook test(s) failed"
    exit 1
fi
echo "all claude hook tests passed"
