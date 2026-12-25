# NexusForge

**Build. Execute. Secure. Recover.**

NexusForge is an autonomous execution infrastructure platform for disposable microVM workloads, built on the [Virtax](https://github.com/boxd-sh/virtax) SDK (`virtax@0.1.19`). It provisions microVMs from a pinned golden snapshot, resizes each one to the requested vCPU/RAM shape and verifies it via `machine.get`, runs each workload in its own dedicated network with an active in-guest egress probe, rolls back untrusted code from snapshots, self-heals failures in a fresh microVM, live-migrates running environments between workers with `machine.move`, and proves cleanup against the Virtax API. AgentForge runs a real model plan → execute → repair loop when an LLM key is configured, FlashCI runs real clone/install/test/build commands in live mode, and VMShield scans real workspace files inside the guest.

Four engines share one control plane:

| Engine | What it runs | Security policy | Highlights |
| --- | --- | --- | --- |
| **AgentForge** | Model loop (plan → write `solution.py`/tests in guest → run tests → repair with real failure output) or a labelled deterministic fallback when no LLM key is set | Registry & API allowlist | Per-task isolated microVM, no shared state between agents; model calls host-side, guest execution real on a live cluster |
| **FlashCI** | Ephemeral CI/CD pipelines: clone a repo (or build a self-contained fixture), install deps, run the detected test command, build and package an artifact | CI allowlist | Clean microVM per run; a deliberate injected crash is recovered automatically |
| **VMShield** | In-guest scan of real files: credential regexes, unsafe `eval`/`exec`/shell patterns, world-writable permissions, root uid, offline manifest inventory, sha256 integrity manifest | Strict isolation (always) | Pre-execution snapshot, active egress probe + firewall read-back, untrusted VM destroyed, clean snapshot restored & boot-verified, untrusted-write marker checked absent |
| **Forge Runtime** | General commands and batch jobs | Open / configurable | Raw `machine.exec` in a throwaway microVM with verified teardown |

![NexusForge overview](docs/overview.png)

## Quickstart

Requirements: Node.js 20+ (developed on v24; the Virtax SDK itself needs Node 22+), pnpm 9+ (developed on 11.20). No Docker, no database server, and no Virtax cluster are needed for the explicit local sandbox demo (macOS or Linux workstation is fine).

```bash
pnpm install
cp .env.example .env        # NF_MODE=sandbox for the local demo; edit for live

# Development: API on :8787 + Vite dashboard on :5173 (proxies /api and /metrics)
pnpm dev

# Production-style: build the dashboard, then serve API + UI from :8787
pnpm build
pnpm start
```

Open <http://localhost:5173> in dev, or <http://localhost:8787> after `pnpm build && pnpm start`.

`NF_MODE` is **required** and has no implicit default. With `NF_MODE=sandbox`, NexusForge runs the official `virtax/testing` fake control plane in-process; guest execution and timings are simulated and labelled as such. It builds the golden snapshot from the `NF_BASE_IMAGE` OCI image, pins it across workers, and seeds a persistent `dev-sandbox` environment plus four demo workloads. Live results are never produced from sandbox mode.

To run the signature proof from a terminal:

```bash
pnpm cli stress
```

Or press **Run 20-workload stress test** on the Overview or Stress Test page.

### Running against a live Virtax cluster (strict live mode)

Live mode is **fail-closed**: set `NF_MODE=live` plus `VIRTAX_API` and `VIRTAX_API_KEY`, and NexusForge refuses to start (non-zero exit, no HTTP listener) if the mode is missing, credentials are missing, or the cluster cannot be reached. It never silently falls back to sandbox mode. `/api/health` reports `ok: false` (HTTP 503 on error) if initialization fails.

1. **Server requirements (official Virtax install requirements):** a Linux host (Debian/Fedora/RHEL-family, x86-64 or arm64) with systemd, glibc ≥ 2.34, kernel ≥ 6.17, `/dev/kvm`, SSH access with passwordless sudo, and enough disk for the boot image and snapshot pool. A macOS workstation cannot host a cluster; it only runs the `vx` client and NexusForge. Cloud VMs need nested/bare-metal virtualization. Multi-node clusters additionally need an NVMe-oF target and an S3-compatible pool; worker nodes build the `virtax_host.ko` DKMS module. Required ports: control API 7400, console 7480, ingress public range (commonly 30000–32767), DNS 53/80/443 if used. Full provisioning steps are in `docs/LIVE_VERIFICATION.md` (which mirrors the official `virtax-install` one-server flow).
2. **Install/verify the official client:** `curl -fsSL https://storage.googleapis.com/virtax-releases/install-vx.sh | sh`, then `vx version` and `jq --version`. Export `VIRTAX_API` (bare control-node address/DNS name on port 7400, or an `https://api.example.com` TLS ingress name) and `VIRTAX_API_KEY` from `.virtax-state/api-key` or `vx key create`. For a self-signed cluster CA, set `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`.
3. **Configure NexusForge** in `.env` (never commit it):

```bash
NF_MODE=live
VIRTAX_API=10.0.0.10                 # or https://api.example.com
VIRTAX_API_KEY=...                   # operator API key, never printed/logged
NF_SEED=false
PORT=8787
NF_AUTH_TOKENS=<long-random-token>:admin:dhruva
NF_LLM_API_KEY=...                   # optional, for the real AgentForge model loop
NF_LLM_BASE_URL=https://api.openai.com/v1
NF_LLM_MODEL=gpt-4o-mini
NF_LLM_MAX_ITERATIONS=3
```

4. **Start and verify:** `pnpm build && pnpm start`, then run `scripts/verify-live.sh` with `NEXUSFORGE_TOKEN` set to your admin token. It checks `/api/health` is `mode=live, status=ready`, submits a real workload, requires a real guest `uname`/`/proc/meminfo` output, verifies isolation/egress checks and cleanup, runs a measured benchmark, and fails on any sandbox fallback. See [LIVE_VERIFICATION.md](LIVE_VERIFICATION.md) for the full phase-by-phase live procedure and [BENCHMARKS.md](BENCHMARKS.md) for real-cluster timing methodology.

**Status in this repository:** live mode has **not** been exercised here because no Linux server/SSH access and no Virtax/LLM credentials were available in this environment (see [LIVE_VERIFICATION.md](LIVE_VERIFICATION.md)). The strict fail-closed behavior, configuration validation, and sandbox demo are locally tested; live cluster results are pending real credentials.

Optional configuration for genuine agent execution and API security is documented under [Configuration](#configuration): `NF_LLM_API_KEY` enables the real model loop, and `NF_AUTH_TOKENS` / `NF_API_TOKEN` enable token auth + RBAC (`viewer` / `operator` / `admin`).

## The signature proof: 20 workloads, 4 engines, 8 checks

`POST /api/stress-test` (or **Stress Test → Run stress test**) submits 20 workloads simultaneously:

- 5 AgentForge tasks (2 vCPU / 2 GiB each)
- 5 FlashCI pipelines (2 vCPU / 2 GiB each) — lane 3, `ci-checkout-v2`, is configured with `failOnce` to crash on its first attempt
- 5 VMShield strict scans (1 vCPU / 1 GiB each)
- 5 Forge Runtime jobs (1 vCPU / 1 GiB each)

That is **30 vCPU and 30 GiB requested at once**. The default concurrency limit is 24, so all 20 can be in flight together; the scheduler still assigns work to `worker-1` (16 vCPU / 64 GiB), `worker-2` (16 / 64) and `worker-3` (8 / 32) by resource envelope.

![Stress test results](docs/stress-test.png)

Every lane runs the same pipeline: schedule → provision a dedicated network and microVM from the golden snapshot → verify isolation and egress → (strict only) capture pre-execution snapshot → execute → auto-recover on failure → (strict only) tear down the untrusted VM, restore the snapshot and verify boot → destroy everything.

Eight proof checks are evaluated and the run is marked `completed` only when every lane finishes and all eight pass:

| Check | What is asserted | How it is verified |
| --- | --- | --- |
| `provision` | All 20 microVMs cold-started from the golden snapshot at their requested shape | Every workload reached `running` via `machine.until`, was resized with `machine.resize` and read back via `machine.get` to confirm the vCPU/memory shape (recorded as a per-workload security check); startup timings averaged |
| `isolation` | 20 workloads → 20 distinct dedicated networks, one member each | `network.members` read back per workload, compared to its machine |
| `parallel` | Workloads really ran concurrently | Peak active microVMs sampled from live state; threshold `min(10, maxConcurrent)` |
| `egress` | Firewall config matches policy **and** the guest observes matching reachability | `machine.get` reads back each net0 egress config field-by-field; an active probe runs inside the guest (`wget`/`nslookup`/`nc` emit `NF_PROBE tcp443|dns53|tcp22=reachable|blocked`) and the runtime compares observed reachability with the policy's allow rules |
| `failure` | Deliberate failure was detected | A lane failed on its first attempt with a non-zero exit and an error message (injected via `NF_INJECT_CRASH=1` in a crashable step) |
| `recovery` | Failed workload was rebuilt automatically | A fresh microVM (new machine ID) was booted from the golden point, resized/verified, isolation re-verified, the plan re-run and exited 0 |
| `rollback` | VMShield restored from the pre-execution snapshot | Untrusted VM + boot disk removed, snapshot restored as a new machine, post-restore verify exec confirmed `/workspace/.nf-untrusted-write` is absent, exited 0; all 5/5 |
| `cleanup` | Zero leaked resources | After the run, `machine.list`, `disk.list`, `network.list` and `point.list` are checked for every lane's resources, plus a sweep for any resource still carrying the `nexusforge.workload` label |

The finalized run is archived in SQLite with 8 checks, 20 lane records, a timeline, and a summary: success rate, avg/p50/p95/max cold start, avg execution and lane total, recovery time, peak concurrent microVMs / vCPU / memory, unique microVMs and networks booted, rollbacks verified, cleanup verified, per-engine breakdown, and total duration.

Representative sandbox result (official fake control plane and simulated guest command timings — **not** physical boot or execution numbers; run on a live cluster for real timings):

```
20/20 completed · 8/8 checks passed · peak 20 concurrent microVMs · 30 vCPU / 30 GiB
avg cold start ~150 ms · p95 ~180 ms · failure recovered in ~120 ms · 5/5 rollbacks · cleanup verified
```

### Benchmark

`POST /api/benchmark` (or `pnpm cli benchmark`) runs one measured cycle: create a dedicated network, cold-start a 1 vCPU / 1024 MiB microVM from the golden point, verify its shape via `machine.resize`/`machine.get`, execute a command in the guest, capture a snapshot, then remove the machine, snapshot and network, verify absence via `get` calls, and report per-phase and total wall-clock milliseconds. The result carries `mode: "sandbox" | "live"` and an explicit note: sandbox timings measure the in-process `virtax/testing` fake control plane, not physical microVM boots. For live concurrency scaling (1/2/5/10/20 workloads with capacity checks and p50/p95), run `node scripts/benchmark-live.mjs 1 2 5 10 20`; see [BENCHMARKS.md](BENCHMARKS.md).

## Architecture

```
                    ┌──────────────────────────────────────────────────────────┐
  Browser ─────────▶│ React 19 + Vite + Tailwind dashboard (7 pages)           │
                    │ Overview · Workloads · Environments · Stress Test ·      │
                    │ Security · Observability · Automation                    │
                    └───────────────┬──────────────────────────┬───────────────┘
                       REST /api/*  │        SSE /api/events  │  Prometheus /metrics
                    ┌───────────────▼──────────────────────────▼───────────────┐
                    │ Express API + SSE bus + Prometheus text exposition       │
                    ├──────────────────────────────────────────────────────────┤
                    │ Runtime (control plane)                                  │
                    │  Scheduler · Pipeline · Recovery controller ·            │
                    │  VMShield rollback · Cleanup verifier · Telemetry sampler│
                    │  Environment lifecycle · Live migration · Templates ·    │
                    │  Stress orchestrator                                     │
                    ├──────────────────┬───────────────────┬───────────────────┤
                    │ SQLite archive   │ Event bus         │ Policy engine     │
                    └──────────────────┴─────────┬─────────┴───────────────────┘
                                                 │ virtax@0.1.19 SDK
                                   ┌─────────────▼─────────────┐
                                   │ Virtax control plane      │
                                   │ sandbox: virtax/testing   │
                                   │ live:    VIRTAX_API       │
                                   └───────────────────────────┘
```

### How NexusForge uses Virtax

The SDK is the only substrate. Nothing is mocked at the orchestration layer.

| Area | Virtax SDK calls |
| --- | --- |
| Golden template | `image.oci`, `network.create` + `machine.device` (network with egress), `machine.create`, `machine.until` (running), `machine.exec` (builder prep), `machine.capture` (pre-execution snapshot → golden point), `point.pin` (best effort across workers), `machine.remove` (builder) |
| Per-workload provisioning | `image.point` (resume from golden or saved point), `network.create`, `machine.create` (with `from`, `device.net`, `on: worker`, labels), `machine.until` (running), `machine.resize` to requested `{ cpus, memory }` followed by `machine.get` shape verification (fails the workload on mismatch), `machine.setEnvironment`, `machine.exec` (with abort signal, timeout and env) |
| Isolation & egress | `network.members` read-back, `machine.get` device egress comparison, per-policy egress rules (strict deny-all, registry allowlist, CI allowlist, open), plus an active in-guest reachability probe (`wget`, `nslookup`, `nc`) whose `NF_PROBE` output is compared with the policy's allow rules |
| Observation | `cluster.version`, `cluster.totals`, `node.list`, `machine.list`, `disk.list`, `network.list`, `point.list`; host CPU/memory from node statistics when reported |
| VMShield rollback | `machine.capture` before untrusted execution, `machine.remove` (`{ disks: "boot" }`), `image.point` + new `network` + `machine.create` from the pre-execution point, `machine.until`, `machine.exec` verifying the untrusted-write marker is absent, teardown; remote repo URLs are fetched under the CI allowlist and locked down with `machine.setEgress` before any scan code runs |
| Environments | `machine.pause`, `machine.resume`, `machine.hibernate`, `machine.wake`, `machine.stop`, `machine.start`, live migration (`machine.move` with `to`, `heldStillAtMost` and `wait`, verified by `machine.get`), snapshot (`machine.capture` + `point.pin`), clone (create persistent env from a point), terminate (`machine.remove` + `disk.remove` + `network.remove`) |
| Verified cleanup | `machine.remove`, `disk.remove`, `network.remove`, `point.remove`, then `machine.list`, `disk.list`, `network.list`, `point.list` absence checks plus `nexusforge.workload` label sweep |

### Repository layout

```
server/                 Express + TypeScript control plane
  src/runtime.ts        Scheduler, workload pipeline, recovery, rollback, cleanup, env/template/settings ops, telemetry, stress orchestrator (~3.3k lines)
  src/plans.ts          Per-engine real command plans, in-guest scanner and findings parser
  src/agent.ts          OpenAI-compatible AgentForge plan → execute → repair client
  src/auth.ts           Token authentication + RBAC middleware (viewer/operator/admin)
  src/policies.ts       Egress/snapshot/rollback policies
  src/simulator.ts      Deterministic fake shell for sandbox-mode exec
  src/db.ts             SQLite archive (node:sqlite) for settings, audit, stress runs
  src/bus.ts            Typed SSE event bus
  src/index.ts          REST API, SSE, Prometheus /metrics, static dashboard serving
web/                    React 19 + Vite + Tailwind v4 dashboard
  src/pages/            Overview, Workloads, Environments, StressTest, Security, Observability, Automation
  src/components/       Shell, shared UI primitives, New Workload modal, Workload drawer
  src/state/store.tsx   SSE-backed reducer store, toasts, global modals
cli/nexusforge.mjs      Zero-dependency CLI (stress, submit, workloads, status, metrics, migrate, benchmark)
scripts/                Fail-closed mode tests, sandbox smoke test, live verification + live benchmark drivers
ops/                    Prometheus scrape config + alerting rules
docs/                   Screenshots
LIVE_VERIFICATION.md    Live-cluster runbook, blockers, recovery/isolation checks, 3-minute demo
BENCHMARKS.md           Live benchmark methodology, required tables, honesty rules
```

## The dashboard

| Page | What you can do |
| --- | --- |
| **Overview** | Live posture: active/completed workloads, avg cold start, allocated capacity, latest stress run scoreboard, recent workloads, cluster capacity bars, engine cards |
| **Workloads** | Filter by status, engine or origin; search; inspect any workload in a drawer (pipeline stages, logs, timings, isolation/egress/rollback evidence, security findings, machine specs); cancel or retry; submit new work |
| **Environments** | Persistent microVMs and retained workload environments; start/stop/pause/resume/hibernate/wake with strict phase transitions; live-migrate a running microVM to the least-loaded other worker (`machine.move`, same machine/disks/network); snapshot, clone, terminate; golden + snapshot template library |
| **Stress Test** | Launch the 20-workload proof; watch 20 live lane cards grouped by engine; 8 proof checks; measured results table; timeline; cleanup & rollback evidence; run history archived in SQLite |
| **Security** | VMShield chain of custody for the selected run; isolation, egress read-back + active guest probe, snapshot, restore and boot-verify results; scanner findings labelled guest-scanner vs modeled-in-sandbox; the four policies; evidence table |
| **Observability** | Cluster CPU/memory time series, allocated vCPU/memory, active microVMs, worker inventory, telemetry provenance and `GET /metrics` preview |
| **Automation** | Live-editable settings (auto-recovery, max recoveries, auto-cleanup, concurrency, scheduler strategy, timeout, CPU/memory alert thresholds), alerts, searchable/filterable audit trail |

![Security page](docs/security.png)

![Environments page](docs/environments.png)

The dashboard uses a glassy dark bento layout over a warm ambient backdrop: a floating pill top navigation on desktop and a bottom pill dock on mobile, translucent rounded cards, a vivid gradient mission hero on Overview and Stress Test, glass modals/drawers, and circular engine/status tiles throughout. All seven pages are fully responsive.

### Settings and automation

- **Scheduler strategies**: `least-loaded` (lowest combined CPU + memory allocation ratio), `spread` (fewest microVMs), `bin-pack` (fullest worker that still fits). Placement respects each worker's CPU and memory capacity from Virtax node inventory.
- **Concurrency limit**: queue depth control. Stress lanes are submitted together; if `maxConcurrent` is below 10, the stress test's `parallel` check lowers its threshold and reports the configured limit.
- **Auto-recovery**: on a non-zero step exit, NexusForge destroys the failed microVM, boot disk, network and pre-snapshot, creates a fresh network, boots a fresh microVM from the golden point, re-verifies isolation, re-captures a strict pre-execution snapshot, increments `recoveries`, and retries the plan. Capped by `maxRecoveries` (0–5). A synthetic failure (`failOnce`) only fires on the first attempt.
- **Auto-cleanup**: destroys microVM, boot disk, network and temporary snapshot after a workload finishes or fails (or when cancelled), then confirms absence via Virtax list calls. When disabled, completed non-stress workloads are retained and appear under Environments → retained. Stress lanes always force cleanup so the proof stays honest.
- **Alert thresholds**: CPU and memory thresholds (30–100%) raise deduplicated warnings when any worker stays above the limit and auto-resolve when it returns below. Failure alerts resolve automatically when recovery succeeds, replaced by an info alert; workloads that finally fail raise a critical alert.

## What is real, modeled, and illustrative

NexusForge is explicit about the boundary between the real Virtax substrate and the sandbox layers. Sandbox is only selected explicitly with `NF_MODE=sandbox`; live mode (`NF_MODE=live`) is wired to the same SDK calls but **has not been verified against a physical cluster in this environment**.

| Thing | Sandbox mode (`NF_MODE=sandbox`, explicit) | Live mode (`NF_MODE=live`, target) |
| --- | --- | --- |
| Machines, boot disks, networks, points, lifecycle, resize, egress, exec calls | Real `virtax@0.1.19` SDK calls answered by the official `virtax/testing` fake control plane in-process | Real `virtax@0.1.19` SDK calls against `VIRTAX_API` |
| Golden snapshot, clones, environments, rollback, cleanup, vCPU/RAM resize + `machine.get` shape verification | Real control-plane objects and shape read-back through the SDK (the fake control plane records the resize) | Same code path; not exercised here |
| Guest command execution (CI clone/install/test/build, scanner, probe, agent tests) | Deterministic fake shell (`simulator.ts`); commands do not actually run. Output lines are prefixed/labelled `[sandbox] modeled` where they describe execution | Real `machine.exec` output from real commands inside the microVM; the golden builder installs git/node/npm/python3/pip/curl/bind-tools via `apk add` |
| Active egress probe results | Modeled by the simulator from the policy allow rules (so it tests the control-plane comparison logic, not kernel networking) | Real `wget`/`nslookup`/`nc` probes inside the guest, compared against the policy's allow rules |
| AgentForge model loop | Real host-side model calls when `NF_LLM_API_KEY` is set (plan → guest test → repair); guest test execution itself is modeled in sandbox | Real host-side model calls and real Python self-test execution inside the microVM; deterministic fallback if no key is configured |
| AgentForge fallback / FlashCI sandbox output | Labelled deterministic fallback (2 self-checks) / modeled 2-test fixture output | Real commands and real test output |
| Step timings (cold start, exec, recovery) | Simulated guest command durations plus in-process fake control-plane latency; **not** a physical boot benchmark | Real wall-clock timings; use `POST /api/benchmark` / `pnpm cli benchmark` |
| Host CPU / memory | Modeled from worker capacities, allocations and baseline load; labeled `modeled` in the UI and `nexusforge_host_metric_source` | `node.usage.cpu` / `node.memoryInUse` when the cluster reports them, otherwise modeled |
| Per-workload CPU / memory curves in the drawer | Modeled from engine profile and execution phase; labeled as modeled in the UI | Modeled (no guest metrics agent is attached) |
| VMShield findings | Structured `NF_FINDING` lines produced by the simulator (labelled `modeled (sandbox)`) | In-guest scanner inspecting actual workspace files: credential regexes, unsafe `eval`/`exec`/shell patterns, world-writable permissions, root uid; lightweight heuristic scanner, **not** a full SAST/CVE advisory engine. Remote repos are cloned if a real URL is supplied, otherwise a labelled training fixture is generated |
| VMShield isolation, egress, snapshot, destroy, restore and boot-verify steps | Real SDK operations and read-backs (plus modeled probe reachability in sandbox) | Real SDK operations, read-backs and real in-guest probe enforcement |
| 8 stress checks and cleanup verification | Computed from real SDK list/read calls and runtime state | Same |
| Environment live migration (`Migrate` button, `POST /api/environments/:id/migrate`, `pnpm cli migrate`) | Real `machine.move` call with `to`, `heldStillAtMost: 5000` and `wait: true`, followed by `machine.get` placement verification — answered by the official `virtax/testing` fake control plane | Same SDK call path against a real cluster; not exercised here |
| Authentication / RBAC | Real token middleware when `NF_AUTH_TOKENS` / `NF_API_TOKEN` is set; disabled by default for local demo | Same |
| Settings, audit trail, stress runs | Persisted in SQLite (`node:sqlite`); transient workloads, environments and templates are not restored on restart (in-flight stress runs are marked failed) | Same |

Not implemented, and not claimed: instant memory cloning, multi-host scheduling beyond Virtax's own `on:` placement, automatic live migration of workloads (only explicit environment migration via `machine.move`), full SAST/SCA/CVE advisory engines, a guest telemetry agent, or live-cluster verification (no credentials were available; see [LIVE_VERIFICATION.md](LIVE_VERIFICATION.md) for the exact pending checklist and [BENCHMARKS.md](BENCHMARKS.md) for why sandbox timings are not physical measurements). In sandbox mode, no guest command is actually executed — the honest caveat is printed in the UI, API state (`meta.telemetryNote`), logs and benchmark results.

## CLI

The CLI talks to a running control plane over HTTP (default `http://localhost:8787`, override with `NEXUSFORGE_URL`). Zero dependencies.

```bash
pnpm cli status
pnpm cli workloads --limit 10
pnpm cli stress
pnpm cli submit --engine flashci --repo https://github.com/octocat/Hello-World --branch master --fail-once
pnpm cli submit --engine vmshield --repo https://github.com/octocat/Hello-World --branch master --scan-type untrusted-pr
pnpm cli submit --engine general --command "echo hello from a microVM && uname -sm"
pnpm cli submit --engine agentforge --task "Write a function that merges two sorted lists"
pnpm cli migrate dev-sandbox                  # live-migrate to the least-loaded other worker
pnpm cli migrate dev-sandbox --to worker-3    # or name the target worker
pnpm cli benchmark                            # measure one provision → exec → snapshot → cleanup cycle
pnpm cli metrics
```

Add `--json` to `stress`, `submit`, `workloads`, `status`, `migrate` or `benchmark` for machine-readable output. `stress` exits non-zero unless every lane completed and all 8 checks passed; `submit` exits non-zero unless the workload completed. `migrate` with no environment argument lists running environments. When API auth is enabled, pass `--token <token>` or set `NEXUSFORGE_TOKEN`; the CLI sends `Authorization: Bearer <token>`.

## API, SSE and metrics

Key REST endpoints (all JSON). When `NF_AUTH_TOKENS` / `NF_API_TOKEN` is configured, every route below except `/api/health` and `/metrics` requires `Authorization: Bearer <token>` or `X-API-Key`; SSE (`/api/events`) and `/metrics` also accept `?token=`. Roles: `viewer` (GET only), `operator` (submit/cancel/retry, environments, stress, benchmark), `admin` (everything, including `PUT /api/settings`).

- `GET /api/health` (public), `GET /api/state` — health and the complete UI snapshot (includes `auth: { enabled, role, user }`)
- `GET /api/events` — server-sent events (`meta.updated`, `workload.updated`, `workload.removed`, `environment.updated`, `environment.removed`, `template.updated`, `template.removed`, `telemetry.updated`, `alert.created`, `alert.updated`, `alerts.cleared`, `audit.created`, `settings.updated`, `stress.updated`)
- `GET /api/workloads`, `POST /api/workloads`, `GET /api/workloads/:id`, `POST /api/workloads/:id/cancel`, `POST /api/workloads/:id/retry`
- `GET/POST /api/environments`, `POST /api/environments/:id/{start,stop,pause,resume,hibernate,wake,snapshot,clone,action,migrate}`, `DELETE /api/environments/:id` — `migrate` accepts an optional `{ "to": "worker-N" }` body; without it the least-loaded eligible other worker is chosen
- `GET /api/templates`, `POST /api/templates/:id/clone`, `DELETE /api/templates/:id`
- `GET /api/policies`, `GET/PUT/PATCH /api/settings`
- `GET /api/audit`, `GET /api/alerts`, `POST /api/alerts/clear`
- `POST /api/stress-test`, `GET /api/stress-test`, `GET /api/stress-test/latest`, `GET /api/stress-test/history`, `GET /api/stress-test/:id`
- `POST /api/benchmark` — measured network/provision/exec/snapshot/cleanup cycle (labelled sandbox vs live)
- `GET /metrics` — Prometheus exposition (workloads by status/engine, recoveries, live migrations, host CPU/memory/VMs and metric source, environments by phase, active alerts, stress last-run info, worker capacity, allocated vCPU, build info)

`ops/prometheus.yml` and `ops/alerting-rules.yml` contain a ready scrape config and alert rules built on these series.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | API + dashboard port |
| `NF_MODE` | **required** (no default) | `live` or `sandbox`. Missing/invalid aborts startup; live never falls back to sandbox |
| `VIRTAX_API` | unset | Required for `NF_MODE=live`. Bare control address/DNS name (port 7400) or `https://api.example.com` |
| `VIRTAX_API_KEY` | unset | Required for `NF_MODE=live`. Operator API key; never commit or log it |
| `NODE_EXTRA_CA_CERTS` | unset | Path to a cluster `ca.pem` when the Virtax control API uses a private CA |
| `NF_ENV_FILE` | unset | Optional single explicit env file path; when unset, `.env` in the workspace root and `server/` are loaded |
| `NF_BASE_IMAGE` | `docker.io/library/alpine:3.20` | OCI image used to build the golden snapshot |
| `NF_SEED` | `true` | Set `false` to skip the seed environment and demo workloads |
| `NF_DB_PATH` | `data/nexusforge.db` | SQLite archive for settings, audit and stress runs |
| `NF_AUTH_TOKENS` | unset (auth disabled) | Token + RBAC list: `token:viewer|operator|admin[:name],...` or JSON array of `{token, role, name}`; tokens 8+ chars |
| `NF_API_TOKEN` | unset | Shorthand for a single admin token |
| `NF_LLM_API_KEY` | unset | Enables the real AgentForge model loop (OpenAI-compatible `/chat/completions`) |
| `NF_LLM_BASE_URL` | `https://api.openai.com/v1` | OpenAI-compatible API base URL |
| `NF_LLM_MODEL` | `gpt-4o-mini` | Model name |
| `NF_LLM_MAX_ITERATIONS` | `3` | Max plan → test → repair iterations (1–5) |
| `NF_LLM_TIMEOUT_MS` | `60000` | Per-model-request timeout |
| `NF_LLM_JSON_MODE` | `true` | Set `false` to omit `response_format: json_object` |
| `NF_STRESS_USE_LLM` | `false` | Set `true` to use the model loop for stress-lane AgentForge workloads too |

## Five-minute demo script

1. **Overview** — point out the explicit Sandbox badge and honest telemetry note; 4 engines, one control plane; cluster capacity across 3 workers. (For a live-cluster demo, follow the three-minute live script in [LIVE_VERIFICATION.md](LIVE_VERIFICATION.md).)
2. **Stress Test → Run stress test** — 20 lane cards grouped by engine light up; `ci-checkout-v2` fails once, gets rebuilt in a fresh microVM; VMShield lanes restore from snapshots; the 8 checks flip to passed; cleanup shows 0 leaked resources.
3. Click the recovered lane (or any VMShield lane) — logs labelled as sandbox-modeled, timings, sizing check, isolation/egress read-backs + active probe, pre-snapshot and rollback evidence, before/after machine IDs.
4. **Workloads → New workload** — submit a VMShield strict scan or a Forge Runtime command with `fail once` enabled to show auto-recovery live; toggle auto-cleanup off and run a command to see a retained environment appear under **Environments**.
5. **Environments** — pause/resume/hibernate/wake `dev-sandbox`, snapshot, clone from template, terminate.
6. **Security** — VMShield chain of custody for the latest strict run alongside findings labelled `modeled (sandbox)` locally (or `guest scanner` on a live cluster) and the four policies.
7. **Observability** — CPU/memory spike during the stress run, allocated capacity, worker table, scrape preview.
8. **Automation** — change concurrency or scheduler strategy and save; show the audit trail and alerts; mention Prometheus via `GET /metrics` and `pnpm cli stress`.

## Credits

Built for the Virtax hackathon on top of [boxd-sh/virtax](https://github.com/boxd-sh/virtax) — the SDK that provides the microVM control plane, networking, snapshots, points and exec primitives this project orchestrates.
