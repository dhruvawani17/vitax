#!/usr/bin/env node
// NexusForge CLI — talks to a running NexusForge control plane over HTTP.
// Zero dependencies. Requires Node 20+ (global fetch).

const BASE = (process.env.NEXUSFORGE_URL || "http://localhost:8787").replace(/\/$/, "");
const argv = process.argv.slice(2);
const command = argv[0];

const useColor = process.stdout.isTTY && !process.env.NO_COLOR && !argv.includes("--no-color");
const c = {
  reset: useColor ? "\x1b[0m" : "",
  dim: useColor ? "\x1b[2m" : "",
  bold: useColor ? "\x1b[1m" : "",
  teal: useColor ? "\x1b[36m" : "",
  green: useColor ? "\x1b[32m" : "",
  yellow: useColor ? "\x1b[33m" : "",
  red: useColor ? "\x1b[31m" : "",
  magenta: useColor ? "\x1b[35m" : "",
  blue: useColor ? "\x1b[34m" : "",
};

function parseArgs(list) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (item.startsWith("--")) {
      const key = item.slice(2);
      const next = list[i + 1];
      if (next === undefined || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(item);
    }
  }
  return { positional, flags };
}

const { positional, flags } = parseArgs(argv.slice(1));
const asJson = Boolean(flags.json);
const TOKEN =
  (typeof flags.token === "string" ? flags.token : "") ||
  process.env.NEXUSFORGE_TOKEN ||
  process.env.NF_API_TOKEN ||
  "";

function out(line = "") {
  process.stdout.write(`${line}\n`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fmtMs(ms) {
  if (ms === undefined || ms === null || Number.isNaN(Number(ms))) return "—";
  const value = Number(ms);
  return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(2)} s`;
}

function fmtMb(mb) {
  if (mb === undefined || mb === null) return "—";
  return mb >= 1024 ? `${(mb / 1024).toFixed(mb % 1024 === 0 ? 0 : 1)} GiB` : `${mb} MiB`;
}

function fmtTime(ts) {
  if (!ts) return "—";
  return new Date(ts).toLocaleTimeString("en-US", { hour12: false });
}

function pad(value, width) {
  const text = String(value);
  return text.length >= width ? text : text + " ".repeat(width - text.length);
}

function padLeft(value, width) {
  const text = String(value);
  return text.length >= width ? text : " ".repeat(width - text.length) + text;
}

const STATUS_COLOR = {
  completed: c.green,
  passed: c.green,
  running: c.teal,
  provisioning: c.teal,
  recovering: c.yellow,
  failed: c.red,
  error: c.red,
  cancelled: c.dim,
  pending: c.dim,
};

function colorStatus(status) {
  return `${STATUS_COLOR[status] ?? ""}${status}${c.reset}`;
}

async function request(path, init = {}) {
  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      ...init,
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch (error) {
    throw new Error(
      `Cannot reach NexusForge at ${BASE}. Start it with "pnpm dev" or "pnpm start" (${error?.cause?.code ?? error?.message ?? "network error"}).`,
    );
  }
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!response.ok) {
    const message = data && typeof data === "object" && data.error ? data.error : `${response.status} ${response.statusText}`;
    throw new Error(message);
  }
  return data;
}

function usage() {
  out(`${c.bold}NexusForge CLI${c.reset} ${c.dim}— autonomous execution infrastructure on Virtax microVMs${c.reset}`);
  out("");
  out(`  ${c.dim}Server:${c.reset} ${BASE} ${c.dim}(override with NEXUSFORGE_URL)${c.reset}`);
  out("");
  out(`${c.bold}USAGE${c.reset}`);
  out("  node cli/nexusforge.mjs <command> [options]");
  out(`  ${c.dim}Auth: set NEXUSFORGE_TOKEN (or --token <token>) when NF_AUTH_TOKENS / NF_API_TOKEN is configured${c.reset}`);
  out("");
  out(`${c.bold}COMMANDS${c.reset}`);
  out(`  ${c.teal}stress${c.reset} [--timeout 180] [--json]`);
  out("      Launch the 20-workload stress test, follow it live, print the 8 proof checks and measured summary.");
  out("      Exits 0 only when every lane completed and all 8 checks passed.");
  out("");
  out(`  ${c.teal}submit${c.reset} [options]`);
  out("      Submit one workload, follow it until terminal, print stages, timings and result.");
  out("      --engine agentforge|flashci|vmshield|general   (default: general)");
  out("      --name <name>                                  optional display name");
  out("      --task <text>                                  AgentForge prompt");
  out("      --repo <repo> --branch <branch>                FlashCI / VMShield target");
  out("      --scan-type <type>                             VMShield: untrusted-pr | dependency-audit | secret-scan | container-image | iac-plan");
  out("      --command <shell>                              Forge Runtime command");
  out("      --cpus <n> --memory-mb <mib>                   resource envelope");
  out("      --policy strict|registry|ci|open               security policy (VMShield is always strict)");
  out("      --timeout <sec>                                execution timeout");
  out("      --fail-once                                    inject one deliberate mid-plan failure");
  out("      --json                                         print final workload JSON");
  out("");
  out(`  ${c.teal}workloads${c.reset} [--limit 20] [--json]`);
  out("      List recent workloads with status, worker, timings and recoveries.");
  out("");
  out(`  ${c.teal}migrate${c.reset} <environment-id|name> [--to <worker>] [--json]`);
  out("      Live-migrate a running environment's microVM to another worker via Virtax machine.move,");
  out("      then verify the new placement with machine.get. Without --to, picks the least-loaded worker.");
  out("");
  out(`  ${c.teal}benchmark${c.reset} [--json]`);
  out("      Measure one provision → resize/verify → exec → snapshot → cleanup cycle against Virtax.");
  out("      Sandbox numbers come from virtax/testing (not physical boots); live mode reports real timings.");
  out("");
  out(`  ${c.teal}status${c.reset} [--json]`);
  out("      Control-plane posture, capacity, workload counts and latest stress run.");
  out("");
  out(`  ${c.teal}metrics${c.reset}`);
  out("      Print Prometheus exposition from GET /metrics.");
  out("");
  out(`${c.bold}EXAMPLES${c.reset}`);
  out(`  ${c.dim}# run the signature 20-workload proof${c.reset}`);
  out("  pnpm cli stress");
  out("");
  out(`  ${c.dim}# submit a FlashCI pipeline with a deliberate crash (auto-recovery proves self-healing)${c.reset}`);
  out("  pnpm cli submit --engine flashci --repo github.com/acme/storefront-api --branch main --fail-once");
  out("");
  out(`  ${c.dim}# run an untrusted VMShield scan under the strict policy${c.reset}`);
  out("  pnpm cli submit --engine vmshield --repo github.com/acme/platform-infra --scan-type untrusted-pr");
  out("");
  out(`  ${c.dim}# live-migrate a running environment to the least-loaded other worker${c.reset}`);
  out("  pnpm cli migrate dev-sandbox");
  out("");
  out(`  ${c.dim}# run any command in a disposable microVM${c.reset}`);
  out('  pnpm cli submit --engine general --command "echo hello from a microVM && uname -sm"');
  out("");
  out(`${c.dim}Docs: https://github.com/boxd-sh/virtax · Dashboard: http://localhost:5173 (dev) or http://localhost:8787 (built)${c.reset}`);
}

async function cmdStatus() {
  const state = await request("/api/state");
  if (asJson) {
    out(JSON.stringify(state, null, 2));
    return;
  }
  const { meta, cluster, hosts, workloads, environments, stressRuns, settings } = state;
  const workers = hosts.filter((host) => host.kind === "worker");
  const active = workloads.filter((w) => !["completed", "failed", "cancelled"].includes(w.status));
  const completed = workloads.filter((w) => w.status === "completed").length;
  const failed = workloads.filter((w) => w.status === "failed").length;
  const recoveries = workloads.reduce((sum, w) => sum + w.recoveries, 0);
  out(`${c.bold}NexusForge${c.reset} ${c.dim}·${c.reset} ${meta.label} ${c.dim}(${meta.mode})${c.reset}`);
  out(`  status        ${colorStatus(meta.status)} ${c.dim}${meta.initMessage ?? ""}${c.reset}`);
  out(`  virtax sdk    ${meta.virtaxSdk} ${c.dim}build ${meta.virtaxBuild}${c.reset}`);
  out(`  endpoint      ${meta.endpoint}`);
  out(`  cluster       leader ${cluster.leader ?? "—"} · ${cluster.workersHealthy}/${cluster.workersTotal} workers healthy · version ${cluster.version ?? "—"}`);
  out(`  workloads     ${active.length} active · ${completed} completed · ${failed} failed · ${recoveries} automatic recoveries`);
  out(`  environments  ${environments.length} (${environments.filter((e) => e.kind === "persistent").length} persistent)`);
  out(`  settings      concurrency ${settings.maxConcurrent} · scheduler ${settings.schedulerStrategy} · autoRecovery ${settings.autoRecovery} · autoCleanup ${settings.autoCleanup}`);
  out("");
  out(`${c.bold}Workers${c.reset}`);
  for (const host of workers) {
    out(
      `  ${pad(host.name, 10)} ${padLeft(host.cpus, 2)} vCPU  ${padLeft(`${host.cpuPct.toFixed(1)}%`, 6)} cpu  ${padLeft(`${host.memPct.toFixed(1)}%`, 6)} mem  ${padLeft(host.activeVms, 2)} VM(s)  ${host.health}/${host.membership}`,
    );
  }
  if (stressRuns.length > 0) {
    const run = stressRuns[0];
    const passed = run.checks.filter((check) => check.status === "passed").length;
    const done = run.lanes.filter((lane) => ["completed", "failed", "cancelled"].includes(lane.status)).length;
    out("");
    out(`${c.bold}Latest stress run${c.reset}`);
    out(
      `  ${run.id}  ${colorStatus(run.status)}  lanes ${done}/${run.config.total}  checks ${passed}/${run.checks.length}  peak ${run.summary?.peakConcurrent ?? run.peakConcurrent ?? "—"} VMs  avg cold start ${run.summary ? fmtMs(run.summary.avgStartupMs) : "—"}`,
    );
  }
}

async function cmdWorkloads() {
  const state = await request("/api/state");
  const limit = Math.max(1, Number(flags.limit) || 20);
  const workloads = [...state.workloads].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  if (asJson) {
    out(JSON.stringify(workloads, null, 2));
    return;
  }
  if (workloads.length === 0) {
    out("No workloads yet.");
    return;
  }
  out(`${c.dim}${pad("ID", 16)} ${pad("NAME", 26)} ${pad("ENGINE", 11)} ${pad("STATUS", 13)} ${pad("WORKER", 9)} ${padLeft("START", 8)} ${padLeft("TOTAL", 8)}  REC${c.reset}`);
  for (const workload of workloads) {
    out(
      `${pad(workload.id, 16)} ${pad(workload.name.slice(0, 25), 26)} ${pad(workload.engine, 11)} ${pad(colorStatus(workload.status), 13 + (useColor ? 9 : 0))} ${pad(workload.worker ?? "—", 9)} ${padLeft(fmtMs(workload.startupMs ?? workload.provisionMs), 8)} ${padLeft(fmtMs(workload.totalMs), 8)}  ${workload.recoveries > 0 ? `${c.yellow}×${workload.recoveries}${c.reset}` : "—"}`,
    );
  }
}

async function cmdMetrics() {
  const response = await fetch(`${BASE}/metrics`);
  if (!response.ok) throw new Error(`GET /metrics failed: ${response.status}`);
  out(await response.text());
}

async function cmdMigrate() {
  const state = await request("/api/state");
  const environments = state.environments ?? [];
  const wanted = positional[0];
  if (!wanted) {
    out(`${c.bold}Running environments${c.reset}`);
    for (const env of environments.filter((item) => item.phase === "running")) {
      out(`  ${env.id}  ${pad(env.name, 24)} ${c.dim}${env.worker ?? "—"} · ${env.machineId ?? "—"} · ${env.cpus} vCPU / ${fmtMb(env.memoryMb)}${c.reset}`);
    }
    throw new Error("Specify an environment id or name to migrate");
  }
  const env = environments.find((item) => item.id === wanted || item.name === wanted);
  if (!env) throw new Error(`No environment matches "${wanted}". Use "pnpm cli migrate" with no argument to list running environments.`);
  const payload = typeof flags.to === "string" ? { to: flags.to } : {};
  const result = await request(`/api/environments/${encodeURIComponent(env.id)}/migrate`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (asJson) {
    out(JSON.stringify(result, null, 2));
    return;
  }
  const migrated = result.environment;
  out(
    `${c.bold}Live-migrated${c.reset} ${migrated.name} ${c.dim}(${migrated.machineId})${c.reset} ${c.green}${result.movedFrom} → ${result.movedTo}${c.reset}`,
  );
  out(`  ${c.dim}same microVM, boot disk and network; placement re-read with machine.get${c.reset}`);
  out(`  ${c.dim}virtax machine.move · ${migrated.phase} · ${migrated.cpus} vCPU / ${fmtMb(migrated.memoryMb)}${c.reset}`);
}

async function cmdStress() {
  const timeoutSec = Math.max(10, Number(flags.timeout) || 180);
  const started = await request("/api/stress-test", { method: "POST" });
  let run = started.run;
  if (!asJson) {
    out(`${c.bold}Stress run launched${c.reset} ${c.dim}${run.id}${c.reset} · ${run.config.total} workloads (5 per engine) · ${run.config.cpusTotal} vCPU / ${fmtMb(run.config.memoryMbTotal)} requested`);
  }
  const deadline = Date.now() + timeoutSec * 1000;
  let lastLine = "";
  while (run.status === "running") {
    if (Date.now() > deadline) {
      if (!asJson) out("");
      throw new Error(`Timed out after ${timeoutSec}s waiting for stress run ${run.id}`);
    }
    await sleep(250);
    const latest = await request("/api/stress-test/latest");
    if (!latest.run) continue;
    run = latest.run;
    if (!asJson) {
      const done = run.lanes.filter((lane) => ["completed", "failed", "cancelled"].includes(lane.status)).length;
      const passed = run.checks.filter((check) => check.status === "passed").length;
      const running = run.lanes.filter((lane) => lane.status === "running").length;
      const line = `  ${c.dim}lanes${c.reset} ${padLeft(done, 2)}/${run.lanes.length || run.config.total}  ${c.dim}live${c.reset} ${padLeft(running, 2)}  ${c.dim}checks${c.reset} ${passed}/${run.checks.length || 8}  ${c.dim}peak${c.reset} ${run.peakConcurrent ?? 0} VMs`;
      if (line !== lastLine) {
        lastLine = line;
        out(line);
      }
    }
  }
  if (asJson) {
    out(JSON.stringify(run, null, 2));
  } else {
    out("");
    out(`${c.bold}Run${c.reset} ${run.id} · ${colorStatus(run.status)} · ${run.mode} mode · duration ${run.completedAt ? fmtMs(run.completedAt - run.startedAt) : "—"}`);
    out("");
    out(`${c.bold}Proof checks${c.reset}`);
    for (const check of run.checks) {
      const icon = check.status === "passed" ? `${c.green}✓${c.reset}` : check.status === "failed" ? `${c.red}✗${c.reset}` : `${c.dim}○${c.reset}`;
      out(`  ${icon} ${pad(check.key, 10)} ${colorStatus(check.status)}  ${c.bold}${check.value ?? ""}${c.reset}`);
      out(`    ${c.dim}${check.detail}${c.reset}`);
    }
    if (run.summary) {
      const s = run.summary;
      out("");
      out(`${c.bold}Measured summary${c.reset}`);
      out(`  success rate       ${s.successRate}% (${s.completed}/${s.total} completed, ${s.failed} failed)`);
      out(`  peak concurrency   ${s.peakConcurrent} microVMs · ${s.peakVcpu} vCPU · ${fmtMb(s.peakMemoryMb)}`);
      out(`  cold start         avg ${fmtMs(s.avgStartupMs)} · p50 ${fmtMs(s.p50StartupMs)} · p95 ${fmtMs(s.p95StartupMs)} · max ${fmtMs(s.maxStartupMs)}`);
      out(`  execution          avg ${fmtMs(s.avgExecutionMs)} · avg lane total ${fmtMs(s.avgTotalMs)}`);
      out(`  run duration       ${fmtMs(s.totalMs)}`);
      out(`  auto-recovery      ${s.recovered} rebuilt${s.recoveryMs !== undefined ? ` · ${fmtMs(s.recoveryMs)}` : ""}`);
      out(`  rollbacks verified ${s.rollbacksVerified}/5`);
      out(`  cleanup verified   ${s.cleanupVerified}/${s.total} · ${s.uniqueMachines} microVMs / ${s.uniqueNetworks} networks booted in total`);
      out("");
      out(`${c.bold}Per engine${c.reset}`);
      out(`  ${pad("ENGINE", 12)} ${padLeft("LANES", 5)} ${padLeft("DONE", 5)} ${padLeft("REC", 4)} ${padLeft("COLD START", 10)} ${padLeft("EXEC", 9)} ${padLeft("TOTAL", 9)}`);
      for (const entry of s.perEngine) {
        out(
          `  ${pad(entry.engine, 12)} ${padLeft(entry.total, 5)} ${padLeft(entry.completed, 5)} ${padLeft(entry.recovered, 4)} ${padLeft(fmtMs(entry.avgStartupMs), 10)} ${padLeft(fmtMs(entry.avgExecutionMs), 9)} ${padLeft(fmtMs(entry.avgTotalMs), 9)}`,
        );
      }
    }
    const interesting = run.lanes.filter((lane) => lane.recoveries > 0 || lane.exitCode !== 0 || lane.status !== "completed");
    if (interesting.length > 0) {
      out("");
      out(`${c.bold}Notable lanes${c.reset}`);
      for (const lane of interesting) {
        out(
          `  ${pad(lane.name, 24)} ${pad(colorStatus(lane.status), 10)} exit ${lane.exitCode ?? "—"} · recoveries ${lane.recoveries}${lane.recoveredFrom ? ` ${c.dim}(${lane.recoveredFrom})${c.reset}` : ""}`,
        );
      }
    }
  }
  if (run.status !== "completed") process.exitCode = 1;
}

async function cmdSubmit() {
  const engine = flags.engine || "general";
  if (!["agentforge", "flashci", "vmshield", "general"].includes(engine)) {
    throw new Error("--engine must be one of agentforge, flashci, vmshield, general");
  }
  const payload = { engine };
  if (flags.name) payload.name = flags.name;
  if (flags.task) payload.task = flags.task;
  if (flags.repo) payload.repo = flags.repo;
  if (flags.branch) payload.branch = flags.branch;
  if (flags["scan-type"]) payload.scanType = flags["scan-type"];
  if (flags.command) payload.command = flags.command;
  if (flags.cpus) payload.cpus = Number(flags.cpus);
  if (flags["memory-mb"]) payload.memoryMb = Number(flags["memory-mb"]);
  if (flags.policy) payload.policyId = flags.policy;
  if (flags.timeout) payload.timeoutSec = Number(flags.timeout);
  if (flags["fail-once"]) payload.failOnce = true;

  const created = await request("/api/workloads", { method: "POST", body: JSON.stringify(payload) });
  let workload = created.workload;
  if (!asJson) {
    out(`${c.bold}Submitted${c.reset} ${workload.name} ${c.dim}(${workload.id})${c.reset} · ${workload.engine} · ${workload.vcpu} vCPU / ${fmtMb(workload.memoryMb)} · policy ${workload.policyName}`);
  }
  const timeoutSec = Math.max(30, (Number(flags.timeout) || workload.timeoutSec || 120) + 30);
  const deadline = Date.now() + timeoutSec * 1000;
  let lastStatus = "";
  let lastStage = "";
  const terminal = ["completed", "failed", "cancelled"];
  while (!terminal.includes(workload.status)) {
    if (Date.now() > deadline) {
      if (!asJson) out("");
      throw new Error(`Timed out waiting for workload ${workload.id}`);
    }
    await sleep(200);
    const result = await request(`/api/workloads/${workload.id}`);
    workload = result.workload;
    if (!asJson) {
      const activeStage = workload.stages.find((stage) => stage.status === "active");
      const stageKey = activeStage ? `${activeStage.label}` : "";
      if (workload.status !== lastStatus || stageKey !== lastStage) {
        lastStatus = workload.status;
        lastStage = stageKey;
        const good = ["completed"].includes(workload.status);
        const bad = ["failed", "cancelled"].includes(workload.status);
        out(`  ${bad ? c.red : good ? c.green : c.dim}${fmtTime(Date.now())}${c.reset} ${colorStatus(workload.status)}${stageKey ? ` ${c.dim}· ${stageKey}${c.reset}` : ""}`);
      }
    }
  }

  if (asJson) {
    out(JSON.stringify(workload, null, 2));
  } else {
    out("");
    out(`${c.bold}${workload.name}${c.reset} ${colorStatus(workload.status)}${workload.exitCode !== undefined ? ` · exit ${workload.exitCode}` : ""}${workload.recoveries > 0 ? ` · ${c.yellow}recovered ×${workload.recoveries}${c.reset}` : ""}`);
    if (workload.statusReason) out(`  ${c.dim}${workload.statusReason}${c.reset}`);
    if (workload.result) out(`  ${workload.result}`);
    out(`  ${c.dim}worker${c.reset} ${workload.worker ?? "—"} · ${c.dim}machine${c.reset} ${workload.machineId ?? "—"} · ${c.dim}network${c.reset} ${workload.networkId ?? "—"}`);
    out(
      `  ${c.dim}schedule${c.reset} ${fmtMs(workload.scheduleMs)} · ${c.dim}cold start${c.reset} ${fmtMs(workload.startupMs ?? workload.provisionMs)} · ${c.dim}exec${c.reset} ${fmtMs(workload.executionMs)} · ${c.dim}cleanup${c.reset} ${fmtMs(workload.cleanupMs)} · ${c.dim}total${c.reset} ${fmtMs(workload.totalMs)}`,
    );
    out("");
    out(`${c.bold}Pipeline${c.reset}`);
    for (const stage of workload.stages) {
      const icon = stage.status === "done" ? `${c.green}✓${c.reset}` : stage.status === "failed" ? `${c.red}✗${c.reset}` : stage.status === "skipped" ? `${c.dim}–${c.reset}` : stage.status === "active" ? `${c.teal}…${c.reset}` : `${c.dim}○${c.reset}`;
      out(`  ${icon} ${pad(stage.label, 20)} ${c.dim}${stage.detail ?? ""}${c.reset}`);
    }
    if (workload.security && workload.security.checks.length > 0) {
      out("");
      out(`${c.bold}Isolation & security${c.reset} ${c.dim}· egress ${workload.security.egressMode} · ${workload.security.egressVerified ? "verified" : "unverified"}${workload.security.rolledBack ? " · rolled back" : ""}${c.reset}`);
      for (const check of workload.security.checks) {
        out(`  ${check.passed ? `${c.green}✓${c.reset}` : `${c.red}✗${c.reset}`} ${pad(check.name, 38)} ${c.dim}${check.detail}${c.reset}`);
      }
    }
    if (workload.logs.length > 0) {
      out("");
      out(`${c.bold}Logs${c.reset} ${c.dim}(last ${Math.min(8, workload.logs.length)} of ${workload.logs.length})${c.reset}`);
      const tail = workload.logs.slice(-8);
      for (const line of tail) {
        const color = line.stream === "stderr" ? c.red : line.stream === "system" ? c.teal : line.stream === "security" ? c.green : "";
        out(`  ${c.dim}${fmtTime(line.at)}${c.reset} ${color}${line.line}${c.reset}`);
      }
    }
  }
  if (workload.status !== "completed") process.exitCode = 1;
}

async function cmdBenchmark() {
  const { benchmark } = await request("/api/benchmark", { method: "POST" });
  if (asJson) {
    out(JSON.stringify(benchmark, null, 2));
    return;
  }
  out(`${c.bold}NexusForge benchmark${c.reset} ${c.dim}· ${benchmark.mode} · ${benchmark.worker} · ${benchmark.cpus} vCPU / ${benchmark.memoryMb} MiB${c.reset}`);
  out(`  network create   ${padLeft(fmtMs(benchmark.networkMs), 10)}`);
  out(`  VM boot + resize ${padLeft(fmtMs(benchmark.provisionMs), 10)}`);
  out(`  guest exec       ${padLeft(fmtMs(benchmark.execMs), 10)}   ${c.dim}${benchmark.execOutput}${c.reset}`);
  out(`  snapshot capture ${padLeft(fmtMs(benchmark.snapshotMs), 10)}`);
  out(`  verified cleanup ${padLeft(fmtMs(benchmark.cleanupMs), 10)}`);
  out(`  total            ${padLeft(fmtMs(benchmark.totalMs), 10)}   ${c.dim}cleaned=${benchmark.cleaned}${c.reset}`);
  out("");
  out(`${c.yellow}${benchmark.note}${c.reset}`);
}

async function main() {
  switch (command) {
    case "stress":
      await cmdStress();
      break;
    case "submit":
      await cmdSubmit();
      break;
    case "workloads":
      await cmdWorkloads();
      break;
    case "status":
      await cmdStatus();
      break;
    case "metrics":
      await cmdMetrics();
      break;
    case "migrate":
      await cmdMigrate();
      break;
    case "benchmark":
    case "bench":
      await cmdBenchmark();
      break;
    case "help":
    case "--help":
    case "-h":
    case undefined:
      usage();
      break;
    default:
      out(`Unknown command: ${command}`);
      out("");
      usage();
      process.exitCode = 1;
  }
}

main().catch((error) => {
  process.stderr.write(`${c.red}Error:${c.reset} ${error?.message ?? error}\n`);
  process.exitCode = 1;
});
