import type { FakeEntry, FakeExec, FakeRan } from "virtax/testing";

/**
 * Guest command simulator for Virtax's in-process fake control plane.
 *
 * NexusForge always drives workloads through the real `virtax` SDK and real
 * gRPC calls. When NF is running in sandbox mode (no VIRTAX_API configured),
 * the SDK's official fake control plane answers those calls and delegates
 * `machine.exec` to this function. It models what a command inside the
 * ephemeral microVM prints, including a real non-zero exit for injected
 * failures so the orchestration, recovery and cleanup code paths are exercised
 * exactly as they are against a live cluster.
 */

const encoder = new TextEncoder();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function short(text: string, max = 92): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function hash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function linesFor(engine: string, step: number, env: Readonly<Record<string, string>>): string[] {
  const task = short(env.NF_TASK ?? "autonomous agent task");
  const repo = env.NF_REPO || "github.com/acme/storefront-api";
  const branch = env.NF_BRANCH || "main";
  const scan = env.NF_SCAN || "untrusted-pr";
  const seed = env.NF_WORKLOAD_ID || "wl";
  const digest = hash(`${seed}:${step}`);

  if (engine === "agentforge") {
    if (step === 0) {
      return [
        `[agent] task: ${task}`,
        "[agent] deterministic fallback plan (no NF_LLM_API_KEY configured — no model calls are made)",
        "[sandbox] guest command output is modeled by virtax/testing, not executed by a real kernel",
        "[agent] workspace ready at /workspace · python 3.12 · node 22 · git 2.45",
      ];
    }
    if (step === 1) {
      return [
        "[sandbox] modeled guest exec · python3 test runner (fallback solution has 2 checks)",
        "PASS test_solve_sorts_items",
        "PASS test_solve_empty_payload",
        "2/2 tests passed",
      ];
    }
    return [
      "[agent] artifact written to /workspace/result.json",
      `[agent] artifact sha256:${digest}${hash(seed).slice(0, 4)}…c21e`,
      "[agent] task complete — result ready for collection",
    ];
  }

  if (engine === "flashci") {
    if (step === 0) {
      return [
        `[sandbox] modeled pipeline · repository ${repo} @ ${branch}`,
        "[ci] git clone / fixture repository prepared in /workspace/repo",
        "[sandbox] dependency installation is modeled by virtax/testing — no real npm/pip process runs in sandbox mode",
        "[ci] dependency installation complete",
      ];
    }
    if (step === 1) {
      return [
        "[sandbox] modeled `npm test` execution inside the fake control plane (fixture repository has 2 tests)",
        "TAP version 13",
        "# tests 2",
        "# pass 2",
        "# fail 0",
        "[ci] Tests 2 passed (2)",
      ];
    }
    return [
      "[ci] npm run build (modeled in sandbox)",
      `[ci] artifact /workspace/artifact.tar.gz ready · trace ${digest}`,
      "[sandbox] artifact contents are model-only in sandbox mode",
    ];
  }

  if (engine === "vmshield") {
    if (step === 1) {
      return [
        `[sandbox] modeled scan of training fixture · profile ${scan} · trace ${digest}`,
        "[shield] SBOM inventory · 1 package entry resolved from manifest (modeled in sandbox)",
        "NF_FINDING|NF-SEC-SECRETS|high|Hardcoded secret material detected|Modeled sandbox finding: scanner matched a hardcoded credential pattern in fixture src/app.py line 2 (AKIA…EXAMPLE).",
        "NF_FINDING|NF-SEC-CODE|medium|Unsafe dynamic code execution pattern|Modeled sandbox finding: scanner matched eval() in fixture src/app.py line 4.",
        "NF_FINDING|NF-SEC-PERMS|low|World-writable file in payload|Modeled sandbox finding: fixture src/app.py has mode 0666 (o+w).",
        "NF_FINDING|NF-SEC-ROOT|info|Workload scan executes as root inside the guest|Scanner ran as uid 0 inside the single-tenant microVM; blast radius is bounded by the KVM boundary, dedicated network and strict egress policy.",
        "[shield] scan complete",
      ];
    }
    if (step === 2) {
      return [
        `[shield] integrity manifest recorded · 3 file(s) hashed · trace ${digest}`,
        "[shield] pre-execution snapshot held outside the untrusted workload boundary",
        "[shield] scan complete · clean rollback authorized",
      ];
    }
    return [
      `[shield] profile: ${scan}`,
      "[sandbox] modeled egress probe output",
    ];
  }

  // General Forge Runtime
  if (step === 0) {
    return [
      "[runtime] booted ephemeral job from nexus-golden-base",
      "[runtime] workdir /workspace · CPU and memory bounded by microVM shape",
    ];
  }
  if (step === 1) {
    const custom = env.NF_CUSTOM_COMMAND?.trim();
    if (custom) {
      return [`[runtime] $ ${short(custom, 120)}`, "[runtime] executing command inside microVM", "[runtime] command exited with code 0"];
    }
    return [
      "[runtime] processing batch 07/07 (2,400 records)",
      "[runtime] deduplicate → transform → verify pipeline complete",
      `[runtime] output checksum ${digest}… · 0 errors`,
    ];
  }
  return ["[runtime] artifact written to /workspace/output.json", "[runtime] job finished successfully"];
}

const CRASH: Record<string, string[]> = {
  agentforge: [
    "FATAL: generated module raised RuntimeError while executing self-test",
    "RuntimeError: cannot import 'ledger.audit' — generated module incomplete",
    "[agent] execution exited with code 1",
  ],
  flashci: [
    "FAIL tests/integration/checkout.test.ts > completes payment intent",
    "Error: expected response status 201 but received 500",
    "[ci] Tests: 1 failed, 1 passed · command exited with code 1",
  ],
  vmshield: [
    "[shield] runtime probe crashed: malformed sample triggered parser fault",
    "[shield] scan worker exited with code 1 before completing integrity manifest",
  ],
  general: [
    "[runtime] worker process exited unexpectedly (exit code 1)",
    "[runtime] batch 04/07 failed: checksum mismatch on shard",
  ],
};

export async function simulateExec(exec: FakeExec, files: Map<string, FakeEntry>): Promise<FakeRan> {
  const env = exec.env;
  const engine = env.NF_ENGINE || "general";
  const step = Number(env.NF_STEP_INDEX ?? "0");
  const special = env.NF_SPECIAL;

  if (special === "verify-restore") {
    await sleep(90 + Math.random() * 60);
    return {
      code: 0,
      output: [
        "[sandbox] modeled post-rollback integrity check",
        "[shield] machine booted from clean pre-execution snapshot",
        "[shield] rollback verified: untrusted-write marker absent",
        "",
      ].join("\n"),
    };
  }

  if (special === "egress-probe") {
    await sleep(80 + Math.random() * 40);
    const mode = env.NF_PROBE_MODE || "deny-all";
    const allowed = new Set((env.NF_PROBE_ALLOW || "").split(",").map((s) => s.trim()).filter(Boolean));
    const reach = (port: string) => (mode === "unrestricted" || allowed.has(port) ? "reachable" : "blocked");
    return {
      code: 0,
      output: [
        "[sandbox] modeled active egress probe (reachability derived from policy allow rules)",
        `NF_PROBE tcp443=${reach("443")}`,
        `NF_PROBE dns53=${reach("53")}`,
        `NF_PROBE tcp22=${reach("22")}`,
        "",
      ].join("\n"),
    };
  }

  if (special === "clone-repo") {
    await sleep(120 + Math.random() * 80);
    const repo = env.NF_REPO || "repository";
    return {
      code: 0,
      output: [
        `[sandbox] modeled git clone --depth 1 --branch ${env.NF_BRANCH || "main"} ${repo} /workspace/repo`,
        "[ci] repository fetch complete (modeled by virtax/testing in sandbox mode)",
        "",
      ].join("\n"),
    };
  }

  if (special === "agent-init") {
    await sleep(60 + Math.random() * 40);
    return {
      code: 0,
      output: [
        "[sandbox] modeled agent workspace init",
        `[agent] task: ${short(env.NF_TASK ?? "autonomous agent task")}`,
        "[agent] workspace ready at /workspace",
        "",
      ].join("\n"),
    };
  }

  if (special === "agent-test") {
    await sleep(160 + Math.random() * 80);
    const line = env.NF_AGENT_TEST_NOTE || "[sandbox] modeled test execution inside the fake control plane";
    return {
      code: 0,
      output: [
        line,
        "PASS test_case_1",
        "PASS test_case_2",
        "PASS test_case_3",
        "PASS test_case_4",
        "4/4 tests passed",
        "",
      ].join("\n"),
    };
  }

  if (special === "agent-package") {
    await sleep(60 + Math.random() * 40);
    return {
      code: 0,
      output: [
        "[agent] artifact /workspace/result.json written (modeled in sandbox)",
        "[agent] task complete",
        "",
      ].join("\n"),
    };
  }

  const base = Number(env.NF_STEP_DELAY_MS ?? "520");
  const delay = Math.max(25, base * (0.78 + Math.random() * 0.44));
  await sleep(delay);

  const inject = env.NF_INJECT_CRASH === "1" && env.NF_STEP_CRASHABLE === "1";
  if (inject) {
    const crash = CRASH[engine] ?? CRASH.general!;
    return { code: 1, errors: `${crash.join("\n")}\n` };
  }

  const lines = linesFor(engine, step, env);
  const output = `${lines.join("\n")}\n`;
  const artifactPath = env.NF_ARTIFACT_PATH;
  if (artifactPath) {
    files.set(artifactPath, {
      type: "ENTRY_TYPE_FILE",
      bytes: encoder.encode(JSON.stringify({ engine, step, lines, at: Date.now() }, null, 2)),
      mode: 0o644,
    });
  }
  return { code: 0, output };
}
