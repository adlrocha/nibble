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
# Minimal PATH that deliberately omits `column` (the sandbox image has no
# bsdextrautils), proving tabs formatting depends only on curl, jq and bash.
TOOLS="$WORK/no-column"
mkdir -p "$TOOLS"
for tool in bash jq cat env; do
    ln -s "$(command -v "$tool")" "$TOOLS/$tool"
done
FIXTURE="$WORK/tabs.json"
PAYLOAD="$WORK/payload.json"
export FIXTURE PAYLOAD

cat >"$FIXTURE" <<'EOF'
[
  {"id":"TAB1","title":"Example","url":"https://example.com/","type":"page","webSocketDebuggerUrl":"ws://localhost:9222/devtools/page/TAB1"},
  {"id":"TAB2","title":"","url":"https://empty.example/","type":"page","webSocketDebuggerUrl":"ws://localhost:9222/devtools/page/TAB2"},
  {"id":"TAB3","url":"https://missing.example/","type":"page","webSocketDebuggerUrl":"ws://localhost:9222/devtools/page/TAB3"}
]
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
            *throw-text*) jq -nc '{id:1,result:{result:{type:"object"},exceptionDetails:{text:"Uncaught"}}}' ;;
            *throw-error*) jq -nc '{id:1,result:{result:{type:"object"},exceptionDetails:{text:"Uncaught",exception:{description:"ReferenceError: foo is not defined"}}}}' ;;
            *proto-error-no-message*) jq -nc '{id:1,error:{code:-32000}}' ;;
            *proto-error*) jq -nc '{id:1,error:{code:-32000,message:"Cannot find context"}}' ;;
            *empty-response*) true ;;
            *empty-result*) jq -nc '{id:1,result:{}}' ;;
            *function-result*) jq -nc '{id:1,result:{result:{type:"function",description:"function f(){}"}}}' ;;
            *walk*)
                case "${STUB_PAGE_MODE:-ok}" in
                    proto) jq -nc '{id:1,error:{code:-32000,message:"Cannot eval page"}}' ;;
                    exception) jq -nc '{id:1,result:{result:{type:"object"},exceptionDetails:{text:"Uncaught",exception:{description:"TypeError: page boom"}}}}' ;;
                    *) jq -nc --arg v $'Example page\n\nMAIL BODY' '{id:1,result:{result:{type:"string",value:$v}}}' ;;
                esac
                ;;
            *shadowRoot*) jq -nc --arg v $'Example page\n\nMAIL BODY' '{id:1,result:{result:{type:"string",value:$v}}}' ;;
            *document.title*) jq -nc '{id:1,result:{result:{type:"string",value:"Example page"}}}' ;;
            *click-missing*) jq -nc '{id:1,result:{result:{type:"object"},exceptionDetails:{text:"Uncaught",exception:{description:"TypeError: Cannot read properties of null (reading click)"}}}}' ;; 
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
            https://proto-error-no-message.invalid)
                jq -nc '{id:1,error:{code:-32000}}' ;;
            *)
                jq -nc '{id:1,result:{frameId:"F1"}}' ;;
        esac
        ;;
    *) jq -nc '{id:1,error:{code:-32601,message:"unknown method"}}' ;;
esac
EOF
chmod +x "$BIN/websocat"

cat >"$BIN/pkill" <<'EOF'
#!/usr/bin/env bash
exit "${PKILL_STATUS:-0}"
EOF
chmod +x "$BIN/pkill"

run_browser() {
    PATH="$BIN:$PATH" bash "$SCRIPT" "$@"
}

run_browser_env() {
    local key="$1" value="$2"
    shift 2
    env "$key=$value" PATH="$BIN:$PATH" bash "$SCRIPT" "$@"
}

expect_one_line_payload() {
    awk 'END { exit NR != 1 }' "$PAYLOAD" \
        || fail "CDP payload must be one compact JSON line"
}

# tabs prints the header and fixture row without relying on column; an empty
# fixture reports no tabs.
! PATH="$BIN:$TOOLS" command -v column >/dev/null 2>&1 \
    || fail "test PATH should hide column"
out="$(PATH="$BIN:$TOOLS" /bin/bash "$SCRIPT" tabs)"
printf '%s\n' "$out" | awk 'NR==1 { exit ($1=="NUM" && $2=="ID" && $3=="TITLE" && $4=="URL") ? 0 : 1 }' \
    || fail "tabs header malformed: '$out'"
printf '%s\n' "$out" | awk 'NR==2 { exit ($1=="1" && $2=="TAB1" && $3=="Example" && $4=="https://example.com/") ? 0 : 1 }' \
    || fail "tabs row malformed: '$out'"
got="$(printf '%s\n' "$out" | awk 'NR==3')"
expected="$(printf '%-3s  %-4s  %-7s  %s' 2 TAB2 '' 'https://empty.example/')"
[ "$got" = "$expected" ] || fail "empty title shifted URL: '$got'"
got="$(printf '%s\n' "$out" | awk 'NR==4')"
expected="$(printf '%-3s  %-4s  %-7s  %s' 3 TAB3 '' 'https://missing.example/')"
[ "$got" = "$expected" ] || fail "missing title shifted URL: '$got'"
EMPTY_FIXTURE="$WORK/empty.json"
printf '[]\n' >"$EMPTY_FIXTURE"
out="$(FIXTURE="$EMPTY_FIXTURE" PATH="$BIN:$TOOLS" /bin/bash "$SCRIPT" tabs)"
[ "$out" = "No open tabs." ] || fail "empty tabs returned '$out'"
pass "tabs prints header, rows and empty state without column"

# start is a no-op when CDP is reachable; stop reports both pkill outcomes.
out="$(run_browser start)"
[ "$out" = "Chromium debug session already running on port 9222." ] \
    || fail "start returned '$out'"
out="$(run_browser stop)"
[ "$out" = "Chromium debug session stopped." ] || fail "stop returned '$out'"
out="$(run_browser_env PKILL_STATUS 1 stop 2>&1)"
[ "$out" = "No debug session found." ] || fail "stop miss returned '$out'"
pass "start is a no-op and stop handles both pkill outcomes"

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
set +e
out="$(run_browser click 1 'click-missing' 2>"$WORK/stderr.txt")"
status=$?
set -e
[ "$status" -ne 0 ] || fail "click exception exited 0"
[ -z "$out" ] || fail "click exception printed stdout: '$out'"
grep -q 'TypeError: Cannot read properties of null (reading click)' "$WORK/stderr.txt" \
    || fail "click exception message: $(cat "$WORK/stderr.txt")"
pass "click builds selector expression and reports exceptions"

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
set +e
out="$(run_browser navigate 1 'https://proto-error-no-message.invalid' 2>"$WORK/stderr.txt")"
status=$?
set -e
[ "$status" -ne 0 ] || fail "navigate bare protocol error exited 0"
[ -z "$out" ] || fail "navigate bare protocol error wrote stdout: '$out'"
grep -q 'error: {"code":-32000}' "$WORK/stderr.txt" \
    || fail "navigate bare protocol error message: $(cat "$WORK/stderr.txt")"
pass "navigate reports frame, DNS and protocol errors on stderr"

# page asks for shadow-root text as well as body text.
out="$(run_browser page 1)"
[ "$out" = $'Example page\n\nMAIL BODY' ] || fail "page returned '$out'"
expect_one_line_payload
command -v node >/dev/null 2>&1 || fail "node is required to run the PAGE_TEXT_JS fixture test"
page_expr="$(jq -r '.params.expression' "$PAYLOAD")"
page_fixture="$(EXPR="$page_expr" node <<'NODE'
const makeNode = (tag, opts = {}) => {
    const node = {
        nodeType: 1,
        tagName: tag.toUpperCase(),
        childNodes: opts.childNodes || [],
        innerText: opts.innerText ?? "",
        textContent: opts.textContent ?? "",
        shadowRoot: opts.shadowRoot || null,
        style: opts.style || { display: "block", visibility: "visible" },
        querySelectorAll(selector) {
            if (selector !== "*") throw new Error(`unexpected selector: ${selector}`);
            const found = [];
            const collect = (parent) => {
                for (const child of parent.childNodes) {
                    if (child.nodeType === 1) {
                        found.push(child);
                        collect(child);
                    }
                }
            };
            collect(this);
            return found;
        },
    };
    if (opts.checkVisibility !== false) {
        node.checkVisibility = (options) => {
            if (!options || !options.checkVisibilityCSS || !options.visibilityProperty) {
                throw new Error("checkVisibility options must check CSS visibility");
            }
            // Chromium reports display: contents as not visible to checkVisibility().
            return node.style.display !== "none" &&
                node.style.display !== "contents" &&
                node.style.visibility !== "hidden" &&
                node.style.visibility !== "collapse";
        };
    }
    return node;
};
const textNode = (value) => ({ nodeType: 3, textContent: value });
const shadowRoot = makeNode("shadow-root", {
    childNodes: [
        makeNode("style", { childNodes: [textNode("div { color: red }")] }),
        makeNode("div", { innerText: "Shadow body" }),
        makeNode("div", {
            innerText: "Hidden shadow",
            style: { display: "block", visibility: "collapse" },
        }),
    ],
});
const body = makeNode("body", {
    childNodes: [
        textNode("Body intro"),
        makeNode("h1", { innerText: "Heading" }),
        makeNode("div", {
            style: { display: "contents", visibility: "visible" },
            childNodes: [makeNode("p", { innerText: "Contents text" })],
        }),
        makeNode("div", { innerText: "", shadowRoot }),
        makeNode("div", {
            innerText: "Hidden CSS",
            style: { display: "block", visibility: "hidden" },
        }),
        makeNode("div", {
            innerText: "Hidden display",
            style: { display: "none", visibility: "visible" },
            checkVisibility: false,
        }),
        makeNode("div", {
            style: { display: "none", visibility: "visible" },
            childNodes: [
                makeNode("div", {
                    shadowRoot: makeNode("shadow-root", {
                        childNodes: [makeNode("div", { innerText: "Hidden shadow ancestor" })],
                    }),
                }),
            ],
        }),
        makeNode("div", {
            style: { display: "none", visibility: "visible" },
            shadowRoot: makeNode("shadow-root", {
                childNodes: [makeNode("div", { innerText: "Hidden shadow host" })],
            }),
        }),
        makeNode("style", { childNodes: [textNode("body { color: red }")] }),
    ],
});
global.document = { body };
global.window = { getComputedStyle: (node) => node.style };
process.stdout.write(eval(process.env.EXPR));
NODE
)"
[ "$page_fixture" = $'Body intro\nHeading\nContents text\n\nShadow body' ] \
    || fail "PAGE_TEXT_JS fixture returned '$page_fixture'"
pass "page extraction executes against a DOM fixture with shadow text, display-contents and hidden/style skips"
set +e
out="$(run_browser_env STUB_PAGE_MODE proto page 1 2>"$WORK/stderr.txt")"
status=$?
set -e
[ "$status" -ne 0 ] || fail "page protocol error exited 0"
[ -z "$out" ] || fail "page protocol error wrote stdout: '$out'"
grep -q 'error: Cannot eval page' "$WORK/stderr.txt" \
    || fail "page protocol error message: $(cat "$WORK/stderr.txt")"
set +e
out="$(run_browser_env STUB_PAGE_MODE exception page 1 2>"$WORK/stderr.txt")"
status=$?
set -e
[ "$status" -ne 0 ] || fail "page exception exited 0"
[ -z "$out" ] || fail "page exception wrote stdout: '$out'"
grep -q 'error: TypeError: page boom' "$WORK/stderr.txt" \
    || fail "page exception message: $(cat "$WORK/stderr.txt")"
pass "page includes shadow-root text, skips hidden nodes and reports errors"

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
out="$(run_browser eval 1 'throw-text' 2>&1)"
status=$?
set -e
[ "$status" -ne 0 ] || fail "eval exception text fallback exited 0"
printf '%s\n' "$out" | grep -q 'error: Uncaught' \
    || fail "eval exception text fallback message: '$out'"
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
out="$(run_browser eval 1 'function-result')"
[ "$out" = "function f(){}" ] || fail "description fallback returned '$out'"
pass "eval missing result and description fall back"

# Unknown tab ids fail before sending any CDP command.
rm -f "$PAYLOAD"
set +e
out="$(run_browser eval 4 'document.title' 2>&1)"
status=$?
set -e
[ "$status" -ne 0 ] || fail "unknown tab exited 0"
printf '%s\n' "$out" | grep -q "Tab '4' not found" || fail "unknown tab message: '$out'"
[ ! -f "$PAYLOAD" ] || fail "unknown tab still sent a CDP command"
pass "unknown tab fails without CDP call"

echo "browser_test: $PASSED passed"
