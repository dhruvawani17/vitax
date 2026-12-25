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
        "[agent] decomposing task into an execution graph (4 nodes)",
        "[agent] workspace ready at /workspace · python 3.12 · node 22 · git 2.45",
      ];
    }
    if (step === 1) {
      return [
        "[agent] generating solution.py (38 lines) from execution plan",
        "[agent] executing generated module inside microVM sandbox",
        "PASS  validate input schema",
        "PASS  execute core pipeline",
        "PASS  emit structured artifact",
        `[agent] 3/3 checks passed in 0.42s · trace ${digest.slice(0, 6)}`,
      ];
    }
    return [
      "[agent] writing /workspace/result.txt",
      `[agent] artifact sha256:${digest}${hash(seed).slice(0, 4)}…c21e`,
      "[agent] task complete — result ready for collection",
    ];
  }

  if (engine === "flashci") {
    if (step === 0) {
      return [
        `[ci] repository ${repo} @ ${branch}`,
        "[ci] cloning into ephemeral runner /workspace/repo",
        "[ci] resolved 142 packages from lockfile in 1.8s",
      ];
    }
    if (step === 1) {
      return [
        "[ci] matrix: node 22.x · linux/x86_64 · runner flashci-ephemeral",
        "[ci] running test suite",
        " ✓ tests/unit/cart.test.ts (14)",
        " ✓ tests/unit/checkout.test.ts (19)",
        " ✓ tests/integration/api.test.ts (15)",
        "[ci] Tests 48 passed (48) · duration 2.41s",
      ];
    }
    return [
      "[ci] building production bundle",
      "[ci] bundle 184.2 kB gzip · 312 modules",
      `[ci] artifact ready: ${repo.split("/").pop() ?? "app"}-${digest}.tar.gz`,
    ];
  }

  if (engine === "vmshield") {
    if (step === 0) {
      return [
        `[shield] profile: ${scan}`,
        "[shield] egress probe · 12 external endpoints over tcp/443, udp/53, tcp/22",
        "[shield] 0/12 reachable · policy=strict (deny 0.0.0.0/0)",
        "[shield] east-west probe · 0 peers visible on dedicated network",
      ];
    }
    if (step === 1) {
      return [
        "[shield] SBOM generated · 87 packages resolved",
        "[shield] secret & PII sweep · 0 credentials, 0 PII tokens in workspace",
        "[shield] static analysis · 3 findings (0 critical, 1 high, 1 medium, 1 low)",
        "[shield] runtime syscall watch · no escape attempts observed",
      ];
    }
    return [
      `[shield] integrity manifest sha256:${digest}…9a07 recorded`,
      "[shield] pre-execution snapshot held outside the untrusted workload boundary",
      "[shield] scan complete · clean rollback authorized",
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
    "[ci] Tests: 1 failed, 47 passed · command exited with code 1",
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
        "[shield] post-rollback integrity check",
        "[shield] machine booted from clean pre-execution snapshot",
        "[shield] untrusted-write markers found: 0 · rollback verified",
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
