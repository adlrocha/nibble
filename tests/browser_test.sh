#!/usr/bin/env bash
# Offline tests for scripts/browser.sh CDP payloads and command parsing.
# Stub curl and websocat stand in for Chromium, so no browser is needed.
#
#   tests/browser_test.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$ROOT/scripts/browser.sh"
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

BIN="$WORK/bin"
mkdir -p "$BIN"
FIXTURE="$WORK/tabs.json"
PAYLOAD="$WORK/payload.json"
export FIXTURE PAYLOAD

cat >"$FIXTURE" <<'EOF'
[{"id":"TAB1","title":"Example","url":"https://example.com/","type":"page","webSocketDebuggerUrl":"ws://localhost:9222/devtools/page/TAB1"}]
EOF

cat >"$BIN/curl" <<'EOF'
#!/usr/bin/env bash
for arg in "$@"; do
    case "$arg" in
        http://localhost:9222/json/version) echo '{"Browser":"Chromium"}'; exit 0 ;;
        http://localhost:9222/json) cat "$FIXTURE"; exit 0 ;;
    esac
done
exit 1
EOF
chmod +x "$BIN/curl"

# Reply like Chromium: requests must be one compact JSON message, and every
# command gets a canned CDP response based on its method and expression.
cat >"$BIN/websocat" <<'EOF'
#!/usr/bin/env bash
payload="$(cat)"
printf '%s' "$payload" >"$PAYLOAD"
if ! printf '%s' "$payload" | awk 'END { exit NR != 1 }'; then
    echo '{"error":{"code":-32700,"message":"JSON: unprocessed input remains"}}'
    exit 0
fi
if ! printf '%s' "$payload" | jq -e . >/dev/null 2>&1; then
    echo '{"error":{"code":-32700,"message":"invalid JSON"}}'
    exit 0
fi
method="$(printf '%s' "$payload" | jq -r '.method')"
case "$method" in
    Runtime.evaluate)
        expr="$(printf '%s' "$payload" | jq -r '.params.expression')"
        case "$expr" in
            *ws-fail*) exit 1 ;;
            *bad-json*) echo 'not json' ;;
            *throw-error*) jq -nc '{id:1,result:{result:{type:"object"},exceptionDetails:{text:"Uncaught",exception:{description:"ReferenceError: foo is not defined"}}}}' ;;
            *proto-error-no-message*) jq -nc '{id:1,error:{code:-32000}}' ;;
            *proto-error*) jq -nc '{id:1,error:{code:-32000,message:"Cannot find context"}}' ;;
            *empty-response*) true ;;
            *empty-result*) jq -nc '{id:1,result:{}}' ;;
            *shadowRoot*) jq -nc --arg v $'Example page\n\nMAIL BODY' '{id:1,result:{result:{type:"string",value:$v}}}' ;;
            *document.title*) jq -nc '{id:1,result:{result:{type:"string",value:"Example page"}}}' ;;
            *click*) jq -nc '{id:1,result:{result:{type:"undefined"}}}' ;;
            *) jq -nc '{id:1,result:{result:{type:"undefined"}}}' ;;
        esac
        ;;
    Page.navigate)
        url="$(printf '%s' "$payload" | jq -r '.params.url')"
        case "$url" in
            https://broken.invalid)
                jq -nc '{id:1,result:{frameId:"F1",errorText:"net::ERR_NAME_NOT_RESOLVED"}}' ;;
            https://proto-error.invalid)
                jq -nc '{id:1,error:{code:-32000,message:"Cannot find frame"}}' ;;
            *)
                jq -nc '{id:1,result:{frameId:"F1"}}' ;;
        esac
        ;;
    *) jq -nc '{id:1,error:{code:-32601,message:"unknown method"}}' ;;
esac
EOF
chmod +x "$BIN/websocat"

run_browser() {
    PATH="$BIN:$PATH" bash "$SCRIPT" "$@"
}

expect_one_line_payload() {
    awk 'END { exit NR != 1 }' "$PAYLOAD" \
        || fail "CDP payload must be one compact JSON line"
}

# eval sends compact params and reads the nested CDP result value.
out="$(run_browser eval 1 'document.title')"
[ "$out" = "Example page" ] || fail "eval returned '$out'"
expect_one_line_payload
jq -e '.method == "Runtime.evaluate" and .params.expression == "document.title" and .params.returnByValue == true' "$PAYLOAD" >/dev/null \
    || fail "eval payload malformed"
pass "eval reads document.title"

# click builds the selector expression and reports the click.
out="$(run_browser click 1 'button[data-x]')"
[ "$out" = "clicked" ] || fail "click returned '$out'"
expect_one_line_payload
jq -e '.params.expression == "document.querySelector(\"button[data-x]\").click()"' "$PAYLOAD" >/dev/null \
    || fail "click payload malformed"
pass "click builds selector expression"

# navigate reports the frame and propagates DNS failures as a non-zero exit.
out="$(run_browser navigate 1 'https://example.com')"
[ "$out" = "navigated to F1" ] || fail "navigate returned '$out'"
expect_one_line_payload
jq -e '.method == "Page.navigate" and .params.url == "https://example.com"' "$PAYLOAD" >/dev/null \
    || fail "navigate payload malformed"
set +e
out="$(run_browser navigate 1 'https://broken.invalid' 2>"$WORK/stderr.txt")"
status=$?
set -e
[ "$status" -ne 0 ] || fail "navigate failure exited 0"
[ -z "$out" ] || fail "navigate failure wrote stdout: '$out'"
grep -q 'navigate failed: net::ERR_NAME_NOT_RESOLVED' "$WORK/stderr.txt" \
    || fail "navigate failure message: $(cat "$WORK/stderr.txt")"
set +e
out="$(run_browser navigate 1 'https://proto-error.invalid' 2>"$WORK/stderr.txt")"
status=$?
set -e
[ "$status" -ne 0 ] || fail "navigate protocol error exited 0"
[ -z "$out" ] || fail "navigate protocol error wrote stdout: '$out'"
grep -q 'error: Cannot find frame' "$WORK/stderr.txt" \
    || fail "navigate protocol error message: $(cat "$WORK/stderr.txt")"
pass "navigate reports frame, DNS and protocol errors on stderr"

# page asks for shadow-root text as well as body text.
out="$(run_browser page 1)"
[ "$out" = $'Example page\n\nMAIL BODY' ] || fail "page returned '$out'"
expect_one_line_payload
jq -e '.params.expression | contains("shadowRoot") and contains("document.body.innerText") and (contains("\\\\n") | not)' "$PAYLOAD" >/dev/null \
    || fail "page payload missing shadow-root traversal or escapes newlines"
pass "page includes shadow-root text with real newline escapes"

# Runtime.evaluate exceptions and protocol errors are errors, not silent nulls.
set +e
out="$(run_browser eval 1 'throw-error' 2>&1)"
status=$?
set -e
[ "$status" -ne 0 ] || fail "eval exception exited 0"
printf '%s\n' "$out" | grep -q 'error: ReferenceError: foo is not defined' \
    || fail "eval exception message: '$out'"
set +e
out="$(run_browser eval 1 'proto-error' 2>&1)"
status=$?
set -e
[ "$status" -ne 0 ] || fail "eval protocol error exited 0"
printf '%s\n' "$out" | grep -q 'error: Cannot find context' \
    || fail "eval protocol error message: '$out'"
set +e
out="$(run_browser eval 1 'proto-error-no-message' 2>&1)"
status=$?
set -e
[ "$status" -ne 0 ] || fail "eval bare protocol error exited 0"
printf '%s\n' "$out" | grep -q 'error: {"code":-32000}' \
    || fail "eval bare protocol error message: '$out'"
set +e
out="$(run_browser eval 1 'empty-response' 2>&1)"
status=$?
set -e
[ "$status" -ne 0 ] || fail "empty CDP response exited 0"
printf '%s\n' "$out" | grep -q 'error: no CDP response for Runtime.evaluate' \
    || fail "empty CDP response message: '$out'"
set +e
out="$(run_browser eval 1 'ws-fail' 2>&1)"
status=$?
set -e
[ "$status" -ne 0 ] || fail "websocat failure exited 0"
printf '%s\n' "$out" | grep -q 'error: websocat failed for Runtime.evaluate' \
    || fail "websocat failure message: '$out'"
set +e
out="$(run_browser eval 1 'bad-json' 2>&1)"
status=$?
set -e
[ "$status" -ne 0 ] || fail "invalid CDP response exited 0"
printf '%s\n' "$out" | grep -q 'error: invalid CDP response for Runtime.evaluate' \
    || fail "invalid CDP response message: '$out'"
pass "eval exception, protocol error, empty/invalid response and websocat failure exit non-zero"

# A result object without a value falls back instead of failing jq.
out="$(run_browser eval 1 'empty-result')"
[ "$out" = "null" ] || fail "empty result returned '$out'"
pass "eval missing result falls back"

# Unknown tab ids fail before sending any CDP command.
rm -f "$PAYLOAD"
set +e
out="$(run_browser eval 2 'document.title' 2>&1)"
status=$?
set -e
[ "$status" -ne 0 ] || fail "unknown tab exited 0"
printf '%s\n' "$out" | grep -q "Tab '2' not found" || fail "unknown tab message: '$out'"
[ ! -f "$PAYLOAD" ] || fail "unknown tab still sent a CDP command"
pass "unknown tab fails without CDP call"

echo "browser_test: $PASSED passed"
