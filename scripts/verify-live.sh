#!/usr/bin/env bash
# Real Virtax cluster verification for NexusForge.
# Requires a running NexusForge server started with NF_MODE=live against a real
# cluster, plus vx/jq/curl/node. Usage:
#   VIRTAX_API=... VIRTAX_API_KEY=... NEXUSFORGE_TOKEN=... scripts/verify-live.sh
#   scripts/verify-live.sh --full   # also flashci, vmshield, agentforge, stress, migration
# Writes raw evidence JSON to reports/ (gitignored). Never prints API keys.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
FULL=0
if [ "${1:-}" = "--full" ]; then FULL=1; fi
BASE="${NEXUSFORGE_URL:-http://localhost:8787}"
OUT="${NF_VERIFY_OUT:-$ROOT/reports}"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$OUT"

fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "PASS: $*"; }
need() { command -v "$1" >/dev/null 2>&1 || fail "required tool '$1' is not installed"; }
for tool in vx jq node curl; do need "$tool"; done
for var in VIRTAX_API VIRTAX_API_KEY NEXUSFORGE_TOKEN; do
  [ -n "${!var:-}" ] || fail "$var is required (do not source a .env that prints or commits secrets)"
done
case "$VIRTAX_API" in
  http://*|*/*) fail "VIRTAX_API must be a bare host/DNS name (port 7400) or https://api.example.com; got an unsupported URL/path" ;;
esac
[ "${NF_MODE:-live}" = "live" ] || fail "this script verifies live mode; unset NF_MODE or set NF_MODE=live for the server"

# 1. Official vx CLI reaches the same cluster.
VX_TMP=$(mktemp -d)
trap 'rm -rf "$VX_TMP"' EXIT
vx whoami --json >"$VX_TMP/whoami.json" || fail "vx whoami failed (check VIRTAX_API, VIRTAX_API_KEY, NODE_EXTRA_CA_CERTS)"
vx node list --json >"$OUT/vx-nodes-$STAMP.json" || fail "vx node list failed"
pass "official vx CLI authenticates and lists cluster nodes (saved to reports/vx-nodes-$STAMP.json)"
if vx version >"$OUT/vx-version-$STAMP.txt" 2>&1; then pass "vx version: $(head -n 1 "$OUT/vx-version-$STAMP.txt")"; fi

api() { curl -sS --max-time 120 -H "Authorization: Bearer $NEXUSFORGE_TOKEN" -H 'Content-Type: application/json' "$@"; }

# 2. Fail-closed live health and state.
curl -sS --max-time 10 "$BASE/api/health" >"$OUT/health-$STAMP.json" || fail "cannot reach NexusForge at $BASE"
jq -e '.ok == true and .mode == "live" and .status == "ready"' "$OUT/health-$STAMP.json" >/dev/null \
  || fail "health is not live/ready: $(cat "$OUT/health-$STAMP.json")"
pass "health ok=true mode=live status=ready (SDK $(jq -r .sdk "$OUT/health-$STAMP.json"), build $(jq -r .virtaxBuild "$OUT/health-$STAMP.json"))"
NOAUTH=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "$BASE/api/state" || true)
[ "$NOAUTH" = "401" ] || fail "expected 401 for unauthenticated /api/state, got $NOAUTH"
api "$BASE/api/state" >"$OUT/state-$STAMP.json"
jq -e '.meta.mode == "live" and .meta.status == "ready" and .auth.enabled == true' "$OUT/state-$STAMP.json" >/dev/null \
  || fail "server state is not live/ready with auth enabled"
pass "token auth enforced; state reports live/ready with $(jq -r '.hosts | map(select(.kind=="worker")) | length' "$OUT/state-$STAMP.json") worker(s)"

# 3. Submit a real strict-isolation workload and wait for verified completion + cleanup.
submit_wait() {
  local label="$1" payload="$2" timeout="${3:-240}"
  local resp id status deadline now wl
  resp=$(api -X POST -d "$payload" "$BASE/api/workloads") || fail "$label submission failed"
  id=$(printf '%s' "$resp" | jq -r '.workload.id // empty')
  [ -n "$id" ] || fail "$label submission returned no workload id: $resp"
  deadline=$(( $(date +%s) + timeout ))
  while true; do
    wl=$(api "$BASE/api/workloads/$id") || fail "$label polling failed"
    status=$(printf '%s' "$wl" | jq -r '.workload.status')
    case "$status" in completed|failed|cancelled) break ;; esac
    now=$(date +%s)
    [ "$now" -lt "$deadline" ] || fail "$label timed out after ${timeout}s (id=$id status=$status)"
    sleep 2
  done
  printf '%s' "$wl" >"$OUT/workload-$label-$STAMP.json"
  printf '%s' "$id"
}

ID=$(submit_wait core '{"engine":"general","name":"live-verify-core","command":"set -e; echo NF_LIVE_OK; uname -srm; nproc; grep MemTotal /proc/meminfo; id -u","cpus":1,"memoryMb":512,"timeoutSec":120,"policyId":"strict"}' 240)
WL="$OUT/workload-core-$STAMP.json"
jq -e '.workload.status == "completed" and .workload.exitCode == 0' "$WL" >/dev/null \
  || fail "core workload did not complete with exit 0: $(jq -c '{status:.workload.status,exitCode:.workload.exitCode,statusReason:.workload.statusReason}' "$WL")"
jq -e '[.workload.logs[].line | select(contains("NF_LIVE_OK"))] | length > 0' "$WL" >/dev/null || fail "core workload logs lack NF_LIVE_OK"
jq -e '[.workload.logs[].line | select(contains("Linux"))] | length > 0' "$WL" >/dev/null || fail "core workload logs lack real Linux uname output"
jq -e '[.workload.logs[].line | select(contains("[sandbox]"))] | length == 0' "$WL" >/dev/null || fail "core workload logs contain sandbox markers"
jq -e '.workload.security.egressVerified == true and (.workload.security.checks | length >= 3) and (.workload.security.checks | all(.passed))' "$WL" >/dev/null \
  || fail "isolation/egress checks did not all pass: $(jq -c '.workload.security' "$WL")"
jq -e '[.workload.security.checks[] | select(.name | test("shape";"i"))] | length == 1 and .[0].passed == true' "$WL" >/dev/null \
  || fail "missing/failed vCPU/RAM shape verification check"
jq -e '.workload.stages | map(select(.key=="cleanup")) | .[0].status == "done"' "$WL" >/dev/null \
  || fail "cleanup stage not done for core workload"
jq -e '.workload.machineId != null and .workload.networkId != null and .workload.worker != null' "$WL" >/dev/null \
  || fail "core workload missing Virtax resource IDs"
pass "real workload $ID completed: machine $(jq -r .workload.machineId "$WL") on $(jq -r .workload.worker "$WL"), vCPU/RAM $(jq -r '"\(.workload.security.checks[] | select(.name|test("shape";"i")) | .detail)"' "$WL")"
pass "isolation/egress checks passed: $(jq -r '.workload.security.checks | map(.name) | join("; ")' "$WL")"
pass "cleanup stage done; evidence saved to reports/workload-core-$STAMP.json"

# 4. Measured live benchmark (real VM boot/exec/snapshot/cleanup).
api -X POST "$BASE/api/benchmark" >"$OUT/benchmark-$STAMP.json" || fail "benchmark request failed"
jq -e '.benchmark.mode == "live" and .benchmark.cleaned == true' "$OUT/benchmark-$STAMP.json" >/dev/null \
  || fail "benchmark is not a cleaned live measurement: $(jq -c '.benchmark // .' "$OUT/benchmark-$STAMP.json")"
jq -e '.benchmark.execOutput | test("bench-ok Linux")' "$OUT/benchmark-$STAMP.json" >/dev/null \
  || fail "benchmark guest output lacks bench-ok Linux: $(jq -r '.benchmark.execOutput' "$OUT/benchmark-$STAMP.json")"
pass "live benchmark cleaned=true: $(jq -r '.benchmark | "net \(.networkMs)ms · provision \(.provisionMs)ms · exec \(.execMs)ms · snapshot \(.snapshotMs)ms · cleanup \(.cleanupMs)ms · total \(.totalMs)ms on \(.worker)"' "$OUT/benchmark-$STAMP.json")"

if [ "$FULL" -eq 1 ]; then
  # 5. FlashCI real fixture pipeline.
  FID=$(submit_wait flashci '{"engine":"flashci","name":"live-verify-flashci","cpus":2,"memoryMb":2048,"timeoutSec":180}' 300)
  FWL="$OUT/workload-flashci-$STAMP.json"
  jq -e '.workload.status == "completed" and .workload.exitCode == 0' "$FWL" >/dev/null || fail "FlashCI workload failed: $(jq -c '{status:.workload.status,reason:.workload.statusReason}' "$FWL")"
  jq -e '.workload.security.checks | all(.passed)' "$FWL" >/dev/null || fail "FlashCI security checks failed"
  pass "FlashCI workload $FID completed with real guest execution"

  # 6. VMShield strict scan with snapshot rollback verification.
  SID=$(submit_wait vmshield '{"engine":"vmshield","name":"live-verify-vmshield","cpus":1,"memoryMb":1024,"timeoutSec":180,"policyId":"strict"}' 300)
  SWL="$OUT/workload-vmshield-$STAMP.json"
  jq -e '.workload.status == "completed" and .workload.exitCode == 0' "$SWL" >/dev/null || fail "VMShield workload failed: $(jq -c '{status:.workload.status,reason:.workload.statusReason}' "$SWL")"
  jq -e '.workload.security.rolledBack == true and .workload.security.egressVerified == true and (.workload.security.checks | all(.passed))' "$SWL" >/dev/null || fail "VMShield isolation/rollback checks failed"
  jq -e '.workload.findings | type == "array" and length > 0' "$SWL" >/dev/null || fail "VMShield produced no findings from guest scanner"
  jq -e '[.workload.findings[] | select(.source == "modeled")] | length == 0' "$SWL" >/dev/null || fail "VMShield findings are modeled, not guest-scanned"
  pass "VMShield workload $SID completed: strict egress + snapshot rollback verified, $(jq -r '.workload.findings | length' "$SWL") real guest finding(s)"

  # 7. AgentForge model loop (or explicitly labelled fallback if no LLM key).
  AID=$(submit_wait agentforge '{"engine":"agentforge","name":"live-verify-agentforge","task":"Write a Python function merge_sorted(a, b) that merges two sorted lists and test it with empty, duplicate and negative values","cpus":2,"memoryMb":2048,"timeoutSec":180,"policyId":"registry"}' 300)
  AWL="$OUT/workload-agentforge-$STAMP.json"
  jq -e '.workload.status == "completed" and .workload.exitCode == 0' "$AWL" >/dev/null || fail "AgentForge workload failed: $(jq -c '{status:.workload.status,reason:.workload.statusReason}' "$AWL")"
  if [ "${NF_VERIFY_REQUIRE_LLM:-0}" = "1" ]; then
    jq -e '.workload.agent.fallback != true and .workload.agent.ranInGuest == true' "$AWL" >/dev/null || fail "AgentForge did not run a real model loop in guest (NF_VERIFY_REQUIRE_LLM=1)"
    pass "AgentForge workload $AID ran a real model loop in guest (model $(jq -r .workload.agent.model "$AWL"), iterations $(jq -r .workload.agent.iterations "$AWL"))"
  else
    pass "AgentForge workload $AID completed (fallback=$(jq -r '.workload.agent.fallback // "unknown"' "$AWL"); set NF_VERIFY_REQUIRE_LLM=1 to require a real model loop)"
  fi

  # 8. 20-workload stress proof on the real cluster.
  api -X POST "$BASE/api/stress-test" >"$OUT/stress-start-$STAMP.json" || fail "stress test launch failed"
  RUN_ID=$(jq -r '.run.id // empty' "$OUT/stress-start-$STAMP.json")
  [ -n "$RUN_ID" ] || fail "stress test returned no run id"
  deadline=$(( $(date +%s) + 600 ))
  while true; do
    api "$BASE/api/stress-test/$RUN_ID" >"$OUT/stress-$STAMP.json"
    status=$(jq -r '.run.status' "$OUT/stress-$STAMP.json")
    [ "$status" = "running" ] || break
    [ "$(date +%s)" -lt "$deadline" ] || fail "stress run $RUN_ID timed out after 600s"
    sleep 3
  done
  jq -e '.run.mode == "live" and .run.status == "completed" and (.run.checks | length == 8) and (.run.checks | all(.status == "passed"))' "$OUT/stress-$STAMP.json" >/dev/null \
    || fail "stress run did not pass live: $(jq -c '{status:.run.status,checks:[.run.checks[]|{key,status,detail}]}' "$OUT/stress-$STAMP.json")"
  jq -e '.run.summary.completed == 20 and .run.summary.cleanupVerified == .run.summary.total' "$OUT/stress-$STAMP.json" >/dev/null \
    || fail "stress summary incomplete: $(jq -c '.run.summary | {completed,total,cleanupVerified}' "$OUT/stress-$STAMP.json")"
  pass "live stress run $RUN_ID: 20/20 completed, 8/8 checks passed, cleanup $(jq -r '.run.summary.cleanupVerified' "$OUT/stress-$STAMP.json")/$(jq -r '.run.summary.total' "$OUT/stress-$STAMP.json") verified"

  # 9. Live migration only when at least two healthy workers exist.
  WORKERS=$(jq -r '.hosts | map(select(.kind=="worker" and .health=="alive" and .placement=="included")) | length' "$OUT/state-$STAMP.json")
  if [ "$WORKERS" -ge 2 ]; then
    api -X POST -d '{"name":"live-verify-migrate","policyId":"open","cpus":1,"memoryMb":512,"engine":"general"}' "$BASE/api/environments" >"$OUT/env-create-$STAMP.json" \
      || fail "persistent environment creation failed"
    ENV_ID=$(jq -r '.environment.id // empty' "$OUT/env-create-$STAMP.json")
    [ -n "$ENV_ID" ] || fail "environment creation returned no id"
    api -X POST -H 'Content-Type: application/json' -d '{}' "$BASE/api/environments/$ENV_ID/migrate" >"$OUT/env-migrate-$STAMP.json" \
      || fail "live migration failed"
    jq -e '.movedFrom != null and .movedTo != null and .movedFrom != .movedTo' "$OUT/env-migrate-$STAMP.json" >/dev/null \
      || fail "migration did not change worker: $(cat "$OUT/env-migrate-$STAMP.json")"
    pass "live migration: $ENV_ID moved $(jq -r .movedFrom "$OUT/env-migrate-$STAMP.json") → $(jq -r .movedTo "$OUT/env-migrate-$STAMP.json")"
    api -X DELETE "$BASE/api/environments/$ENV_ID" >"$OUT/env-terminate-$STAMP.json" || fail "environment termination failed"
    pass "migration test environment terminated"
  else
    echo "SKIP: live migration needs ≥2 healthy/included workers (found $WORKERS)"
  fi
else
  echo "NOTE: run with --full to also verify FlashCI, VMShield rollback, AgentForge, the 20-workload stress run and migration."
fi
echo "Live verification passed. Evidence: reports/*-$STAMP.json"
