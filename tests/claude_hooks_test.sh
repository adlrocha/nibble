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

# Merge path: a settings file nibble already wrote hooks into, plus the
# user's own key and hooks, which must survive.
mkdir -p "$HOME/.claude"
cat > "$HOME/.claude/settings.json" <<'JSON'
{"theme":"dark","hooks":{
  "Stop":[{"hooks":[{"type":"command","command":"AGENT_TASK_ID old"},
                    {"type":"command","command":"my-stop-sound"}]}],
  "PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"my-guard"}]}]}}
JSON
bash "$ROOT/scripts/setup-claude-hooks.sh" >/dev/null
SETTINGS="$HOME/.claude/settings.json"

failures=0
pass() { echo "ok - $1"; }
fail() { echo "not ok - $1"; failures=$((failures + 1)); }

own_hooks() { jq -c '[.hooks[][] | {matcher, hooks: [.hooks[] | select(.command | startswith("my-"))]} | select(.hooks != [])]' "$1"; }
WANT_OWN='[{"matcher":null,"hooks":[{"type":"command","command":"my-stop-sound"}]},{"matcher":"Bash","hooks":[{"type":"command","command":"my-guard"}]}]'
if [ "$(jq -r .theme "$SETTINGS")" = dark ] \
    && [ "$(own_hooks "$SETTINGS" | jq -S .)" = "$(echo "$WANT_OWN" | jq -S .)" ] \
    && ! grep -q 'AGENT_TASK_ID old' "$SETTINGS"; then
    pass "merging keeps the user's settings and hooks and replaces old nibble hooks"
else
    fail "merge: $(head -c 400 "$SETTINGS")"
fi

# Reinstalling changes nothing: no nibble hook is added twice.
BEFORE=$(jq -S . "$SETTINGS")
bash "$ROOT/scripts/setup-claude-hooks.sh" >/dev/null
if [ "$(jq -S . "$SETTINGS")" = "$BEFORE" ]; then
    pass "a reinstall leaves the settings as they were"
else
    fail "a reinstall changed the settings"
fi

# Settings of a shape nibble doesn't know still get the hooks, untouched.
ODD="$WORK/odd"
mkdir -p "$ODD/.claude"
echo '{"hooks":{"Stop":[{"matcher":"x"}],"Foo":3}}' > "$ODD/.claude/settings.json"
if HOME="$ODD" bash "$ROOT/scripts/setup-claude-hooks.sh" >/dev/null 2>&1 \
    && [ "$(jq -c '[.hooks.Stop[0], .hooks.Foo, (.hooks.PreToolUse | length)]' "$ODD/.claude/settings.json")" = '[{"matcher":"x"},3,1]' ]; then
    pass "unknown hook shapes are kept and the hooks still install"
else
    fail "unknown hook shapes: $(head -c 300 "$ODD/.claude/settings.json")"
fi

# An empty settings file gets the hooks too.
EMPTY="$WORK/empty"
mkdir -p "$EMPTY/.claude"
: > "$EMPTY/.claude/settings.json"
if HOME="$EMPTY" bash "$ROOT/scripts/setup-claude-hooks.sh" >/dev/null 2>&1 \
    && [ "$(jq '.hooks.PreToolUse | length' "$EMPTY/.claude/settings.json")" = 1 ]; then
    pass "an empty settings file gets the hooks"
else
    fail "empty settings: '$(head -c 300 "$EMPTY/.claude/settings.json")'"
fi

# nibble's hooks, with the user's own entries taken out.
nibble_hooks() { jq -S '.hooks | map_values(map(.hooks |= map(select(.command | startswith("my-") | not)) | select(.hooks != [])) | map(del(.matcher | nulls)))' "$1"; }

# New-file path: a HOME without settings gets the same nibble hooks.
FRESH="$WORK/fresh"
mkdir -p "$FRESH"
HOME="$FRESH" bash "$ROOT/scripts/setup-claude-hooks.sh" >/dev/null
if [ "$(nibble_hooks "$FRESH/.claude/settings.json")" = "$(nibble_hooks "$SETTINGS")" ]; then
    pass "a new settings file gets the same hooks as a merged one"
else
    fail "new-file and merge paths wrote different hooks"
fi

# run_hook EVENT PAYLOAD: run nibble's hook command for EVENT, return the
# `report status` calls it made. A non-zero exit fails the run: exit 2 from
# PreToolUse would block the tool.
run_hook() {
    local cmd
    cmd=$(jq -r --arg e "$1" '[.hooks[$e][].hooks[].command | select(test("AGENT_TASK_ID"))][0]' "$SETTINGS")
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
cmd=$(jq -r '.hooks.SubagentStop[-1].hooks[0].command' "$SETTINGS")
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
cmd=$(jq -r '.hooks.PreToolUse[-1].hooks[0].command' "$SETTINGS")
: > "$NIBBLE_CALLS"
payload Bash | AGENT_TASK_ID=wrapped bash -c "$cmd"
if grep -qx 'report status wrapped working --by main' "$NIBBLE_CALLS"; then
    pass "AGENT_TASK_ID is used when set"
else
    fail "AGENT_TASK_ID is used when set: $(cat "$NIBBLE_CALLS")"
fi

# The hook that asks in Pi Roam: silent without its folder or for `claude -p`,
# else it leaves the question there and prints the answer it finds.
ASK=$(jq -r '[.hooks.PermissionRequest[].hooks[].command | select(test("roam-ask"))][0]' "$SETTINGS")
ask() { payload Bash | env XDG_RUNTIME_DIR="$WORK/run" CLAUDE_CODE_ENTRYPOINT="$1" timeout 10 bash -c "$ASK"; }
mkdir -p "$WORK/run"
if out=$(ask cli) && [ -z "$out" ]; then pass "no folder: Pi Roam is not asked"; else
    fail "no folder: got '$out'"; fi
ASKS="$WORK/run/nibble-claude-asks"
mkdir -m 700 "$ASKS"
if out=$(ask sdk-cli) && [ -z "$out" ] && [ -z "$(ls "$ASKS")" ]; then pass "a script's claude never waits"; else
    fail "a script's claude: got '$out'"; fi
ask cli > "$WORK/answer" &
asker=$!
for _ in $(seq 50); do asked=$(find "$ASKS" -name '*.json'); [ -n "$asked" ] && break; sleep 0.1; done
if [ "$(jq -r .tool_name "$asked")" = Bash ] && [ "$(stat -c %a "$asked")" = 600 ]; then
    pass "the question waits in the folder, for the user alone"
else
    fail "question: '$asked'"
fi
printf '{"ok":true}' > "${asked%.json}.answer"
wait "$asker"
if [ "$(cat "$WORK/answer")" = '{"ok":true}' ] && [ -z "$(ls "$ASKS")" ]; then
    pass "the answer is Claude's, and nothing stays behind"
else
    fail "answer '$(cat "$WORK/answer")', left '$(ls "$ASKS")'"
fi

# A Mac: no runtime folder, and a `date` without milliseconds.
mkdir -p "$WORK/mac/bin" "$WORK/mac/tmp"
printf '#!/bin/sh\necho Darwin\n' > "$WORK/mac/bin/uname"
printf '#!/bin/sh\n[ "$1" = +%%s ] && echo 1767000000 || echo 17670000003N\n' > "$WORK/mac/bin/date"
chmod +x "$WORK/mac/bin/uname" "$WORK/mac/bin/date"
mkdir -m 700 "$WORK/mac/tmp/nibble-claude-asks"
payload Bash | env -u XDG_RUNTIME_DIR TMPDIR="$WORK/mac/tmp/" PATH="$WORK/mac/bin:$PATH" CLAUDE_CODE_ENTRYPOINT=cli \
    timeout 10 bash -c "$ASK" > "$WORK/answer" &
asker=$!
for _ in $(seq 50); do asked=$(find "$WORK/mac/tmp" -name '*.json'); [ -n "$asked" ] && break; sleep 0.1; done
if [[ "$(basename "$asked")" =~ ^[0-9]+\.[0-9]+\.json$ ]]; then pass "a Mac's question is named as Pi reads it"; else
    fail "a Mac's question: '$asked'"; fi
printf '{}' > "${asked%.json}.answer"
wait "$asker"

if [ "$failures" -gt 0 ]; then
    echo "$failures claude hook test(s) failed"
    exit 1
fi
echo "all claude hook tests passed"
