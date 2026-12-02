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

# Merge path: a settings file nibble already wrote hooks into, plus a key of
# the user's own that must survive.
mkdir -p "$HOME/.claude"
printf '{"theme":"dark","hooks":{"Stop":[{"hooks":[{"type":"command","command":"AGENT_TASK_ID old"}]}]}}' \
    > "$HOME/.claude/settings.json"
bash "$ROOT/scripts/setup-claude-hooks.sh" >/dev/null
SETTINGS="$HOME/.claude/settings.json"

failures=0
pass() { echo "ok - $1"; }
fail() { echo "not ok - $1"; failures=$((failures + 1)); }

if [ "$(jq -r .theme "$SETTINGS")" = dark ] \
    && ! grep -q 'AGENT_TASK_ID old' "$SETTINGS"; then
    pass "merging keeps the user's settings and replaces old nibble hooks"
else
    fail "merge: $(cat "$SETTINGS" | head -c 300)"
fi

# New-file path: a HOME without settings gets the same hooks.
FRESH="$WORK/fresh"
mkdir -p "$FRESH"
HOME="$FRESH" bash "$ROOT/scripts/setup-claude-hooks.sh" >/dev/null
if [ "$(jq -S .hooks "$FRESH/.claude/settings.json")" = "$(jq -S .hooks "$SETTINGS")" ]; then
    pass "a new settings file gets the same hooks as a merged one"
else
    fail "new-file and merge paths wrote different hooks"
fi

# run_hook EVENT PAYLOAD: run the first hook command of EVENT, return the
# `report status` calls it made. A non-zero exit fails the run: exit 2 from
# PreToolUse would block the tool.
run_hook() {
    local cmd
    cmd=$(jq -r --arg e "$1" '.hooks[$e][0].hooks[0].command' "$SETTINGS")
    : > "$NIBBLE_CALLS"
    printf '%s' "$2" | env -u AGENT_TASK_ID bash -c "$cmd" || echo "exit $?"
    grep '^report status' "$NIBBLE_CALLS" || true
}

payload() { printf '{"session_id":"s1","tool_name":"%s"}' "$1"; }
subagent() { printf '{"session_id":"s1","agent_id":"a1","tool_name":"%s"}' "$1"; }

check() {
    local name="$1" event="$2" tool="$3" want="$4" got
    got=$(run_hook "$event" "$(payload "$tool")")
    if [ "$got" = "$want" ]; then pass "$name"; else
        fail "$name: want '$want', got '$got'"; fi
}

check "a question waits on you" PreToolUse AskUserQuestion \
    "report status claude-s1 blocked --message Question for you --by main"
check "a plan waits on you" PreToolUse ExitPlanMode \
    "report status claude-s1 blocked --message Plan ready for review --by main"
check "any other tool is work" PreToolUse Bash \
    "report status claude-s1 working --by main"
check "a failed tool clears blocked" PostToolUseFailure Bash \
    "report status claude-s1 working --by main"
check "a permission dialog blocks" PermissionRequest Bash \
    "report status claude-s1 blocked --message Permission required: Bash --by main"
check "a session starts running" SessionStart Bash "report status claude-s1 running"
check "a prompt starts work" UserPromptSubmit Bash "report status claude-s1 working"
check "a finished turn is idle" Stop Bash "report status claude-s1 idle"
check "a failed turn is idle" StopFailure Bash "report status claude-s1 idle"
check "a closed session exits" SessionEnd Bash "report status claude-s1 exited"
check "a question's permission keeps the question" PermissionRequest AskUserQuestion ""
check "a plan's permission keeps the plan message" PermissionRequest ExitPlanMode ""

# A subagent's tool hooks report on its behalf, so nibble clears a block only
# for the agent that raised it (see apply_attributed_transition).
for event in PreToolUse PostToolUse PostToolUseFailure; do
    got=$(run_hook "$event" "$(subagent Bash)")
    if [ "$got" = "report status claude-s1 working --by a1" ]; then
        pass "subagent $event reports as the subagent"
    else
        fail "subagent $event: got '$got'"
    fi
done
for case in "PreToolUse AskUserQuestion blocked --message Question for you --by a1" \
    "PermissionRequest Bash blocked --message Permission required: Bash --by a1"; do
    set -- $case
    event=$1 tool=$2
    shift 2
    want="report status claude-s1 $*"
    got=$(run_hook "$event" "$(subagent "$tool")")
    if [ "$got" = "$want" ]; then pass "a subagent's $event $tool blocks as the subagent"; else
        fail "subagent $event $tool: want '$want', got '$got'"; fi
done
# An ending subagent releases its own block; output stays empty so the hook
# can never keep the subagent running.
cmd=$(jq -r '.hooks.SubagentStop[0].hooks[0].command' "$SETTINGS")
: > "$NIBBLE_CALLS"
out=$(subagent Task | env -u AGENT_TASK_ID bash -c "$cmd"; echo "exit $?")
if [ "$out" = "exit 0" ] && grep -qx 'report status claude-s1 released --by a1' "$NIBBLE_CALLS"; then
    pass "SubagentStop releases the subagent's block, silently"
else
    fail "SubagentStop: out '$out', calls '$(cat "$NIBBLE_CALLS")'"
fi
got=$(run_hook SubagentStop "$(payload Task)")
if [ -z "$got" ]; then pass "SubagentStop without agent_id reports nothing"; else
    fail "SubagentStop without agent_id: got '$got'"; fi

got=$(run_hook PostToolUse "$(payload Bash)")
if [ "$got" = "report status claude-s1 working --by main" ]; then pass "main-thread PostToolUse is work"; else
    fail "main-thread PostToolUse: got '$got'"; fi

# The wrapper's task id wins over the derived one.
cmd=$(jq -r '.hooks.PreToolUse[0].hooks[0].command' "$SETTINGS")
: > "$NIBBLE_CALLS"
payload Bash | AGENT_TASK_ID=wrapped bash -c "$cmd"
if grep -qx 'report status wrapped working --by main' "$NIBBLE_CALLS"; then
    pass "AGENT_TASK_ID is used when set"
else
    fail "AGENT_TASK_ID is used when set: $(cat "$NIBBLE_CALLS")"
fi

if [ "$failures" -gt 0 ]; then
    echo "$failures claude hook test(s) failed"
    exit 1
fi
echo "all claude hook tests passed"
