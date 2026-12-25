#!/usr/bin/env bash
# Reproducible local sandbox smoke test (explicit NF_MODE=sandbox).
# This verifies the orchestration/UI API surface against virtax/testing only;
# it is NOT live-cluster verification and its timings are simulated.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TSX="$ROOT/server/node_modules/.bin/tsx"
TMP=$(mktemp -d)
PORT="${NF_SANDBOX_TEST_PORT:-18876}"
TOKEN="sandbox-verify-admin-token-123"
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

(cd "$ROOT/server" && exec env NF_ENV_FILE=/dev/null NF_MODE=sandbox NF_AUTH_TOKENS="$TOKEN:admin:verifier" \
  NF_SEED=true NF_DB_PATH="$TMP/sandbox.db" PORT="$PORT" "$TSX" src/index.ts) >"$TMP/server.log" 2>&1 &
SERVER_PID=$!

ready=0
for _ in $(seq 1 60); do
  if curl -sf --max-time 1 "http://127.0.0.1:$PORT/api/health" >"$TMP/health.json" 2>/dev/null; then ready=1; break; fi
  sleep 0.5
done
if [ "$ready" -ne 1 ]; then
  echo "FAIL: sandbox server did not become ready" >&2
  cat "$TMP/server.log" >&2
  exit 1
fi
node - "$TMP/health.json" <<'NODE'
const fs = require("node:fs");
const h = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
if (h.ok !== true || h.mode !== "sandbox" || h.status !== "ready") {
  console.error("unexpected health:", h);
  process.exit(1);
}
console.log("PASS: health ok=true mode=sandbox status=ready");
NODE
if ! grep -q "Explicit sandbox mode" "$TMP/server.log"; then
  echo "FAIL: server did not log explicit sandbox warning" >&2
  exit 1
fi
echo "PASS: explicit sandbox warning logged"

code_noauth=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/state")
[ "$code_noauth" = "401" ] || { echo "FAIL: expected 401 without token, got $code_noauth" >&2; exit 1; }
code_admin=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:$PORT/api/state")
[ "$code_admin" = "200" ] || { echo "FAIL: expected 200 with admin token, got $code_admin" >&2; exit 1; }
echo "PASS: token auth enforced (401 without token, 200 with admin token)"

NEXUSFORGE_URL="http://127.0.0.1:$PORT" NEXUSFORGE_TOKEN="$TOKEN" \
  node "$ROOT/cli/nexusforge.mjs" stress --timeout 180 --json >"$TMP/stress.json"
node - "$TMP/stress.json" <<'NODE'
const fs = require("node:fs");
const run = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
if (run.mode !== "sandbox") throw new Error(`expected sandbox run, got ${run.mode}`);
if (run.status !== "completed") throw new Error(`stress run status ${run.status}`);
if (!Array.isArray(run.checks) || run.checks.length !== 8) throw new Error("expected 8 stress checks");
const failedChecks = run.checks.filter((c) => c.status !== "passed");
if (failedChecks.length) throw new Error(`failed checks: ${failedChecks.map((c) => `${c.key}:${c.detail}`).join("; ")}`);
const s = run.summary;
if (!s) throw new Error("missing stress summary");
if (s.completed !== 20 || s.failed !== 0) throw new Error(`expected 20/20 completed, got ${s.completed}/${s.total}`);
if (s.cleanupVerified !== s.total) throw new Error(`cleanup verified ${s.cleanupVerified}/${s.total}`);
const lanes = run.lanes || [];
if (lanes.length !== 20 || lanes.some((l) => l.status !== "completed")) throw new Error("not all 20 lanes completed");
if (!lanes.some((l) => l.recoveries > 0)) throw new Error("expected at least one auto-recovered lane");
console.log(`PASS: sandbox stress run ${run.id} 20/20 completed, 8/8 checks, cleanup ${s.cleanupVerified}/${s.total}, recovery ${s.recovered}`);
console.log("NOTE: sandbox lane timings are simulated by virtax/testing and are not physical measurements.");
NODE

NEXUSFORGE_URL="http://127.0.0.1:$PORT" NEXUSFORGE_TOKEN="$TOKEN" \
  node "$ROOT/cli/nexusforge.mjs" benchmark --json >"$TMP/benchmark.json"
node - "$TMP/benchmark.json" <<'NODE'
const fs = require("node:fs");
const b = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
if (b.mode !== "sandbox") throw new Error(`expected sandbox benchmark, got ${b.mode}`);
if (b.cleaned !== true) throw new Error("sandbox benchmark cleanup not verified");
if (!b.execOutput || b.execOutput.length === 0) throw new Error("sandbox benchmark missing modeled exec output");
if (!/not a physical microVM boot/i.test(b.note)) throw new Error("sandbox benchmark note missing caveat");
console.log(`PASS: sandbox benchmark ${b.id} cleaned=true (${b.totalMs} ms fake-control-plane cycle; not a live measurement)`);
NODE
echo "Sandbox verification passed. This is NOT live Virtax cluster verification."
