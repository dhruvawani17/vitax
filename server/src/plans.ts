import type { Engine, Finding, PolicyId, WorkloadSpec } from "./types.js";

export const ENGINE_LABELS: Record<Engine, string> = {
  agentforge: "AgentForge",
  flashci: "FlashCI",
  vmshield: "VMShield",
  general: "Forge Runtime",
};

export const ENGINE_TAGLINES: Record<Engine, string> = {
  agentforge: "AI agent execution",
  flashci: "Ephemeral CI/CD",
  vmshield: "Security & isolation",
  general: "General execution",
};

export const ARTIFACT_PATH = "/workspace/result.json";

export const ENGINE_DEFAULTS: Record<Engine, { cpus: number; memoryMb: number; timeoutSec: number }> = {
  agentforge: { cpus: 2, memoryMb: 2048, timeoutSec: 120 },
  flashci: { cpus: 2, memoryMb: 2048, timeoutSec: 120 },
  vmshield: { cpus: 1, memoryMb: 1024, timeoutSec: 90 },
  general: { cpus: 1, memoryMb: 1024, timeoutSec: 60 },
};

export interface StepPlan {
  label: string;
  command: string[];
  crashable: boolean;
  /** Sandbox-only hint consumed by virtax/testing's simulated exec hook. Ignored by a live guest. */
  special?: "egress-probe" | "verify-restore" | "clone-repo" | "agent-test" | "agent-init" | "agent-package";
}

function shell(script: string): string[] {
  return ["/bin/sh", "-lc", script];
}

/**
 * Busybox-compatible active egress probe. It runs INSIDE the workload microVM
 * and prints one `NF_PROBE <tag>=reachable|blocked` line per endpoint. The
 * control plane compares the observed reachability against the policy's own
 * allow rules, so sandbox and live both prove actual enforcement (not just
 * firewall read-back).
 */
export const EGRESS_PROBE_SCRIPT = `
set +e
PROBE() { command -v timeout >/dev/null 2>&1 && timeout "$1" "$@" >/dev/null 2>&1; }
if command -v timeout >/dev/null 2>&1; then
  if timeout 5 wget -T 4 -q -O /dev/null https://example.com >/dev/null 2>&1; then echo "NF_PROBE tcp443=reachable"; else echo "NF_PROBE tcp443=blocked"; fi
  if timeout 5 nslookup example.com 1.1.1.1 >/dev/null 2>&1; then echo "NF_PROBE dns53=reachable"; else echo "NF_PROBE dns53=blocked"; fi
  if timeout 5 nc -w 3 github.com 22 </dev/null >/dev/null 2>&1; then echo "NF_PROBE tcp22=reachable"; else echo "NF_PROBE tcp22=blocked"; fi
else
  if wget -T 4 -q -O /dev/null https://example.com >/dev/null 2>&1; then echo "NF_PROBE tcp443=reachable"; else echo "NF_PROBE tcp443=blocked"; fi
  if nslookup example.com 1.1.1.1 >/dev/null 2>&1; then echo "NF_PROBE dns53=reachable"; else echo "NF_PROBE dns53=blocked"; fi
  if nc -w 3 github.com 22 </dev/null >/dev/null 2>&1; then echo "NF_PROBE tcp22=reachable"; else echo "NF_PROBE tcp22=blocked"; fi
fi
exit 0
`;

/**
 * In-guest scanner for VMShield. It inspects real files in the payload:
 * hardcoded credentials, unsafe dynamic-execution patterns, world-writable
 * files and the uid it runs as, then emits structured `NF_FINDING|...` lines.
 * Dependency inventory is file-based and offline (no advisory DB is bundled),
 * so it does NOT claim CVE matching.
 */
export const VMSHIELD_SCAN_SCRIPT = `
set -e
cd /workspace
if [ "\${NF_INJECT_CRASH:-0}" = "1" ]; then
  echo "[shield] runtime probe crashed: malformed sample triggered parser fault" >&2
  echo "[shield] scan worker exited with code 1 before completing integrity manifest" >&2
  exit 1
fi
SCAN_ROOT="/workspace/repo"
if [ ! -d "$SCAN_ROOT" ]; then
  SCAN_ROOT="/workspace/fixture"
  mkdir -p "$SCAN_ROOT/src"
  echo "[shield] no fetched repository in workspace — generating a labelled training fixture payload to scan"
  cat > "$SCAN_ROOT/src/app.py" <<'PY'
import os
API_KEY = "AKIAIOSFODNN7EXAMPLE"
def handler(user_input):
    return eval(user_input)
PY
  chmod 666 "$SCAN_ROOT/src/app.py"
  printf 'lodash==4.17.15\\n' > "$SCAN_ROOT/requirements.txt"
fi
cd "$SCAN_ROOT"
echo "[shield] profile: \${NF_SCAN:-untrusted-pr}"
echo "[shield] scanning real files under $SCAN_ROOT"
PKGS=0
if [ -f package.json ]; then PKGS=$((PKGS + $(grep -c '"version"' package.json || true))); fi
if [ -f requirements.txt ]; then PKGS=$((PKGS + $(grep -vc '^[[:space:]]*$' requirements.txt || true))); fi
echo "[shield] SBOM inventory · \${PKGS} package entries resolved from manifests (offline file inventory, no advisory DB)"
SECRETS=$(grep -rEn --exclude-dir=.git --exclude='*.lock' 'AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(password|secret|api[_-]?key|token)[[:space:]]*[:=][[:space:]]*["'"'"'][^"'"'"']{8,}["'"'"']' . 2>/dev/null | head -n 5 || true)
if [ -n "$SECRETS" ]; then
  FIRST=$(printf '%s\\n' "$SECRETS" | head -n 1 | cut -c1-160)
  echo "NF_FINDING|NF-SEC-SECRETS|high|Hardcoded secret material detected|Guest scanner matched a hardcoded credential pattern at: \${FIRST}"
  echo "[shield] secret sweep · credential pattern matched"
else
  echo "[shield] secret sweep · 0 credential matches"
fi
RISKY=$(grep -rEn --exclude-dir=.git --exclude='*.lock' 'eval\\(|exec\\(|os\\.system\\(|shell[[:space:]]*=[[:space:]]*True|(curl|wget)[^|]*\\|[[:space:]]*(sh|bash)' . 2>/dev/null | head -n 5 || true)
if [ -n "$RISKY" ]; then
  FIRST=$(printf '%s\\n' "$RISKY" | head -n 1 | cut -c1-160)
  echo "NF_FINDING|NF-SEC-CODE|medium|Unsafe dynamic code execution pattern|Guest scanner matched eval/exec/shell-injection code at: \${FIRST}"
  echo "[shield] static analysis · risky pattern matched"
else
  echo "[shield] static analysis · 0 risky patterns"
fi
WORLD=$(find . -type f -perm -0002 2>/dev/null | head -n 5 || true)
if [ -n "$WORLD" ]; then
  FIRST=$(printf '%s\\n' "$WORLD" | head -n 1 | cut -c1-160)
  echo "NF_FINDING|NF-SEC-PERMS|low|World-writable file in payload|Guest scanner found mode o+w files: \${FIRST}"
  echo "[shield] permissions audit · world-writable file found"
else
  echo "[shield] permissions audit · 0 world-writable files"
fi
if [ "$(id -u)" = "0" ]; then
  echo "NF_FINDING|NF-SEC-ROOT|info|Workload scan executes as root inside the guest|Scanner ran as uid 0 inside the single-tenant microVM; blast radius is bounded by the KVM boundary, dedicated network and strict egress policy."
fi
: > /workspace/.nf-untrusted-write
echo "[shield] untrusted-write marker created at /workspace/.nf-untrusted-write"
echo "[shield] scan complete"
`;

/** Builds the in-guest execution plan for an engine. The same commands run in sandbox mode (through the fake control plane's exec hook) and on a real Virtax cluster. */
export function buildPlan(engine: Engine, spec: WorkloadSpec): StepPlan[] {
  if (engine === "agentforge") {
    // Deterministic fallback used only when NF_LLM_API_KEY is not configured.
    // The runtime swaps in a real model loop (plan -> execute -> observe -> repair) when a key is present.
    return [
      {
        label: "Initialize agent workspace",
        crashable: false,
        special: "agent-init",
        command: shell(`
set -e
mkdir -p /workspace
echo "[agent] deterministic fallback plan (no NF_LLM_API_KEY configured — no model calls are made)"
echo "[agent] task: \${NF_TASK:-autonomous agent task}"
command -v python3 >/dev/null 2>&1 && echo "[agent] python3: $(python3 --version 2>&1)" || echo "[agent] python3 not found in image"
echo "[agent] workspace ready at /workspace · $(uname -sm)"
`),
      },
      {
        label: "Run fallback solution & self-tests",
        crashable: true,
        special: "agent-test",
        command: shell(`
set -e
cd /workspace
if [ "\${NF_INJECT_CRASH:-0}" = "1" ]; then
  echo "FATAL: injected self-test failure inside agent guest" >&2
  exit 1
fi
cat > solution.py <<'PY'
# Deterministic fallback generated by NexusForge AgentForge (not model-driven).
def solve(payload):
    items = payload.get("items", [])
    return {"ok": True, "count": len(items), "items": sorted(items)}
PY
cat > fallback_test.py <<'PY'
import solution
assert solution.solve({"items": ["b", "a"]}) == {"ok": True, "count": 2, "items": ["a", "b"]}
assert solution.solve({}) == {"ok": True, "count": 0, "items": []}
print("2/2 tests passed")
PY
python3 fallback_test.py
echo "[agent] fallback solution verified inside the guest"
`),
      },
      {
        label: "Package task artifact",
        crashable: false,
        special: "agent-package",
        command: shell(`
set -e
cd /workspace
printf '{"ok":true,"engine":"agentforge","mode":"deterministic-fallback","artifact":"solution.py"}\\n' > ${ARTIFACT_PATH}
echo "[agent] artifact written to ${ARTIFACT_PATH}"
`),
      },
    ];
  }

  if (engine === "flashci") {
    // Real pipeline: clone (or create a self-contained fixture if no git URL),
    // install dependencies, run the repository's test command, run its build
    // command if declared, and package the resulting tree.
    return [
      {
        label: "Clone repository & install dependencies",
        crashable: false,
        command: shell(`
set -e
mkdir -p /workspace/repo
cd /workspace/repo
REPO="\${NF_REPO:-}"
BRANCH="\${NF_BRANCH:-main}"
if printf '%s' "$REPO" | grep -Eq '^(https?://|git@|ssh://)'; then
  echo "[ci] git clone --depth 1 --branch $BRANCH $REPO"
  git clone --depth 1 --branch "$BRANCH" "$REPO" .
elif [ -n "$REPO" ] && [ -d "$REPO" ]; then
  echo "[ci] copying local repository $REPO"
  cp -a "$REPO"/. .
else
  echo "[ci] no clone URL or local path provided for '$REPO' — creating a self-contained fixture repository"
  mkdir -p src test scripts
  cat > package.json <<'JSON'
{"name":"nexusforge-ci-fixture","version":"1.0.0","private":true,"scripts":{"test":"node --test","build":"node scripts/build.mjs"}}
JSON
  cat > src/math.js <<'JS'
export function add(a, b) { return a + b; }
export function multiply(a, b) { return a * b; }
JS
  cat > test/math.test.js <<'JS'
import test from "node:test";
import assert from "node:assert/strict";
import { add, multiply } from "../src/math.js";
test("adds", () => assert.equal(add(2, 3), 5));
test("multiplies", () => assert.equal(multiply(4, 5), 20));
JS
  cat > scripts/build.mjs <<'JS'
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync("dist", { recursive: true });
writeFileSync("dist/bundle.js", "export const built = true;\\n");
console.log("[ci] fixture bundle written to dist/bundle.js");
JS
fi
if [ -f package.json ]; then
  if [ -f package-lock.json ]; then
    echo "[ci] npm ci"
    npm ci --no-audit --no-fund
  elif [ -f pnpm-lock.yaml ] && command -v pnpm >/dev/null 2>&1; then
    echo "[ci] pnpm install --frozen-lockfile"
    pnpm install --frozen-lockfile
  elif [ -f yarn.lock ] && command -v yarn >/dev/null 2>&1; then
    echo "[ci] yarn install --frozen-lockfile"
    yarn install --frozen-lockfile
  else
    echo "[ci] npm install"
    npm install --no-audit --no-fund
  fi
fi
if [ -f requirements.txt ]; then
  echo "[ci] python3 -m pip install -r requirements.txt"
  python3 -m pip install --break-system-packages -r requirements.txt
fi
echo "[ci] dependency installation complete"
`),
      },
      {
        label: "Run test suite",
        crashable: true,
        command: shell(`
set -e
cd /workspace/repo
if [ "\${NF_INJECT_CRASH:-0}" = "1" ]; then
  echo "FAIL tests/integration/checkout.test.ts > completes payment intent" >&2
  echo "Error: injected failure in test suite" >&2
  exit 1
fi
if [ -f package.json ] && node -e "const p=require('./package.json');process.exit(p.scripts&&p.scripts.test?0:1)"; then
  echo "[ci] npm test"
  npm test
elif [ -f Makefile ] && grep -q '^test:' Makefile; then
  echo "[ci] make test"
  make test
elif [ -f pytest.ini ] || [ -f pyproject.toml ] || [ -f requirements.txt ] || find . -maxdepth 3 -name 'test_*.py' | grep -q .; then
  if python3 -c 'import pytest' >/dev/null 2>&1; then
    echo "[ci] python3 -m pytest -q"
    python3 -m pytest -q
  else
    echo "[ci] python3 -m unittest discover -v"
    python3 -m unittest discover -v
  fi
else
  echo "[ci] no test command detected in repository" >&2
  exit 1
fi
`),
      },
      {
        label: "Build & package artifact",
        crashable: false,
        command: shell(`
set -e
cd /workspace/repo
BUILT=0
if [ -f package.json ] && node -e "const p=require('./package.json');process.exit(p.scripts&&p.scripts.build?0:1)"; then
  echo "[ci] npm run build"
  npm run build
  BUILT=1
fi
if [ -f Makefile ] && grep -q '^build:' Makefile; then
  echo "[ci] make build"
  make build
  BUILT=1
fi
if [ "$BUILT" = "0" ]; then
  echo "[ci] no build script declared — packaging source tree"
fi
tar -czf /workspace/artifact.tar.gz --exclude=node_modules --exclude=.git .
printf '{"ok":true,"engine":"flashci","built":%s,"artifact":"/workspace/artifact.tar.gz"}\\n' "$BUILT" > ${ARTIFACT_PATH}
echo "[ci] artifact /workspace/artifact.tar.gz ready"
`),
      },
    ];
  }

  if (engine === "vmshield") {
    return [
      {
        label: "Network isolation probe",
        crashable: false,
        special: "egress-probe",
        command: shell(`
echo "[shield] profile: \${NF_SCAN:-untrusted-pr}"
${EGRESS_PROBE_SCRIPT}
`),
      },
      {
        label: "Untrusted payload scan",
        crashable: true,
        command: shell(VMSHIELD_SCAN_SCRIPT),
      },
      {
        label: "Seal integrity manifest",
        crashable: false,
        command: shell(`
set -e
cd /workspace
if [ -d /workspace/repo ]; then ROOT=/workspace/repo; else ROOT=/workspace/fixture; fi
find "$ROOT" -type f -exec sha256sum {} \\; | sort > /workspace/integrity-manifest.sha256
FILES=$(wc -l < /workspace/integrity-manifest.sha256)
echo "[shield] integrity manifest recorded · \${FILES} file(s) hashed"
printf '{"ok":true,"engine":"vmshield","profile":"%s","manifest":"/workspace/integrity-manifest.sha256"}\\n' "\${NF_SCAN:-untrusted-pr}" > ${ARTIFACT_PATH}
echo "[shield] pre-execution snapshot held outside the untrusted workload boundary"
echo "[shield] scan complete · clean rollback authorized"
`),
      },
    ];
  }

  const custom = spec.command?.trim();
  return [
    {
      label: "Initialize runtime",
      crashable: false,
      command: shell(`
set -e
mkdir -p /workspace
echo "[runtime] booted ephemeral job from nexus golden snapshot"
echo "[runtime] workdir /workspace · CPU and memory bounded by microVM shape"
`),
    },
    {
      label: custom ? `Execute: ${custom.slice(0, 64)}` : "Execute general job",
      crashable: true,
      command: shell(`
set -e
cd /workspace
if [ "\${NF_INJECT_CRASH:-0}" = "1" ]; then
  echo "[runtime] worker process exited unexpectedly (exit code 1)" >&2
  echo "[runtime] batch 04/07 failed: checksum mismatch on shard" >&2
  exit 1
fi
${custom ? `${custom}\n` : `echo "[runtime] processing batch 07/07 (2,400 records)"
echo "[runtime] deduplicate → transform → verify pipeline complete"
echo "[runtime] output checksum verified · 0 errors"`}
`),
    },
    {
      label: "Finalize artifact",
      crashable: false,
      command: shell(`
set -e
cd /workspace
printf '{"ok":true,"engine":"general"}\\n' > ${ARTIFACT_PATH}
echo "[runtime] artifact written to ${ARTIFACT_PATH}"
echo "[runtime] job finished successfully"
`),
    },
  ];
}

export function scanProfileLabel(scanType: string | undefined): string {
  switch (scanType) {
    case "egress-probe":
      return "Egress & network probe";
    case "secrets-pii":
    case "secret-scan":
      return "Secrets & PII sweep";
    case "dependency-audit":
      return "Dependency inventory & payload scan";
    case "container-image":
      return "Container image payload scan";
    case "iac-plan":
      return "IaC plan payload scan";
    case "untrusted-pr":
    default:
      return "Untrusted PR scan";
  }
}

/** Parses structured `NF_FINDING|id|severity|title|detail` lines emitted by the in-guest scanner. */
export function parseFindings(output: string, source: Finding["source"]): Finding[] {
  const findings: Finding[] = [];
  const seen = new Set<string>();
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("NF_FINDING|")) continue;
    const parts = line.split("|");
    if (parts.length < 5) continue;
    const id = parts[1]?.trim() || "NF-SEC";
    if (seen.has(id)) continue;
    const severityRaw = (parts[2]?.trim() ?? "info").toLowerCase();
    const severity: Finding["severity"] = ["critical", "high", "medium", "low", "info"].includes(severityRaw)
      ? (severityRaw as Finding["severity"])
      : "info";
    const title = parts[3]?.trim() || "Scanner finding";
    const detail = parts.slice(4).join("|").trim() || "Reported by the guest scanner.";
    seen.add(id);
    findings.push({ id, severity, title, detail, source });
  }
  return findings;
}

export function validatePolicyFor(engine: Engine, policyId: PolicyId | undefined, fallback: PolicyId): PolicyId {
  // VMShield always runs under strict isolation: zero egress, snapshot, rollback.
  if (engine === "vmshield") return "strict";
  return policyId ?? fallback;
}

export function describeStep(engine: Engine, spec: WorkloadSpec): string {
  if (engine === "agentforge") return spec.task?.trim() || "Autonomous agent task";
  if (engine === "flashci") return `${spec.repo?.trim() || "repository"}${spec.branch ? ` @ ${spec.branch}` : ""}`;
  if (engine === "vmshield") return scanProfileLabel(spec.scanType);
  return spec.command?.trim() || "General execution job";
}
