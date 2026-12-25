#!/usr/bin/env bash
# Local regression test for strict mode selection and fail-closed live startup.
# It does NOT need a Virtax cluster and never claims live verification.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TSX="$ROOT/server/node_modules/.bin/tsx"
TMP=$(mktemp -d)
SERVER_PID=""
cleanup() {
  if [ -n "$SERVER_PID" ]; then
    pkill -TERM -P "$SERVER_PID" 2>/dev/null || true
    kill -TERM "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

failures=0
pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*" >&2; failures=$((failures + 1)); }

run_expect_fail() {
  local name="$1" pattern="$2"; shift 2
  local log="$TMP/$name.log"
  set +e
  (cd "$ROOT/server" && env "$@") >"$log" 2>&1
  local code=$?
  set -e
  if [ "$code" -eq 0 ]; then
    fail "$name exited 0; expected non-zero"
    cat "$log" >&2
  elif ! grep -q "$pattern" "$log"; then
    fail "$name failed but did not mention '$pattern'"
    cat "$log" >&2
  else
    pass "$name failed closed (exit $code): $(head -n 1 "$log")"
  fi
}

# 1. NF_MODE is mandatory: no implicit sandbox fallback.
run_expect_fail missing-mode "NF_MODE is required" \
  -u NF_MODE -u VIRTAX_API -u VIRTAX_API_KEY NF_ENV_FILE=/dev/null \
  NF_DB_PATH="$TMP/missing.db" PORT=18871 "$TSX" src/index.ts

# 2. Invalid mode is rejected.
run_expect_fail invalid-mode 'NF_MODE must be "live" or "sandbox"' \
  NF_ENV_FILE=/dev/null NF_MODE=production NF_DB_PATH="$TMP/invalid.db" PORT=18872 "$TSX" src/index.ts

# 3. Live mode without API key is rejected before connecting.
run_expect_fail live-no-key "NF_MODE=live requires VIRTAX_API_KEY" \
  -u VIRTAX_API_KEY NF_ENV_FILE=/dev/null NF_MODE=live VIRTAX_API=127.0.0.1 NF_DB_PATH="$TMP/nokey.db" PORT=18873 "$TSX" src/index.ts

# 4. Live mode with an unreachable cluster exits non-zero and does not fall back to sandbox.
run_expect_fail live-unreachable "no fallback to sandbox" \
  NF_ENV_FILE=/dev/null NF_MODE=live VIRTAX_API=127.0.0.1 VIRTAX_API_KEY=not-a-real-key NF_SEED=false \
  NF_DB_PATH="$TMP/unreachable.db" PORT=18874 "$TSX" src/index.ts
if curl -sf --max-time 2 http://127.0.0.1:18874/api/health >/dev/null 2>&1; then
  fail "live-unreachable still opened an HTTP listener"
else
  pass "live-unreachable did not open an HTTP listener"
fi

# 5. Explicit sandbox mode works and token auth + RBAC remain enforced.
TOKEN="mode-test-admin-token-123"
(cd "$ROOT/server" && exec env NF_ENV_FILE=/dev/null NF_MODE=sandbox NF_AUTH_TOKENS="$TOKEN:admin:tester,viewer-test-token-123:viewer:reader" \
  NF_DB_PATH="$TMP/sandbox.db" PORT=18875 "$TSX" src/index.ts) >"$TMP/sandbox.log" 2>&1 &
SERVER_PID=$!
ready=0
for _ in $(seq 1 60); do
  if curl -sf --max-time 1 http://127.0.0.1:18875/api/health >"$TMP/health.json" 2>/dev/null; then ready=1; break; fi
  sleep 0.5
done
if [ "$ready" -ne 1 ]; then
  fail "explicit sandbox server did not become ready"
  cat "$TMP/sandbox.log" >&2
else
  if grep -q '"ok":true' "$TMP/health.json" && grep -q '"mode":"sandbox"' "$TMP/health.json"; then
    pass "explicit sandbox mode becomes ready and reports mode=sandbox"
  else
    fail "unexpected sandbox health response: $(cat "$TMP/health.json")"
  fi
fi
code_noauth=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:18875/api/state || true)
code_viewer_get=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer viewer-test-token-123" http://127.0.0.1:18875/api/state || true)
code_viewer_post=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer viewer-test-token-123" -H 'Content-Type: application/json' \
  -d '{"engine":"general","command":"echo nope"}' http://127.0.0.1:18875/api/workloads || true)
code_admin_post=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"engine":"general","name":"mode-test-job","command":"echo ok"}' http://127.0.0.1:18875/api/workloads || true)
[ "$code_noauth" = "401" ] && pass "unauthenticated /api/state returns 401" || fail "expected 401 without token, got $code_noauth"
[ "$code_viewer_get" = "200" ] && pass "viewer can read /api/state" || fail "expected 200 for viewer GET, got $code_viewer_get"
[ "$code_viewer_post" = "403" ] && pass "viewer cannot submit workloads (403)" || fail "expected 403 for viewer POST, got $code_viewer_post"
[ "$code_admin_post" = "201" ] && pass "admin can submit a workload (201)" || fail "expected 201 for admin POST, got $code_admin_post"

if [ "$failures" -ne 0 ]; then
  echo "$failures strict-mode regression check(s) failed" >&2
  exit 1
fi
echo "All strict-mode fail-closed and auth checks passed."
