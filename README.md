# NexusForge

**Build. Execute. Secure. Recover.**

NexusForge is an autonomous execution infrastructure platform for disposable microVM workloads, built on the [Virtax](https://github.com/boxd-sh/virtax) SDK (`virtax@0.1.19`). It provisions microVMs from a pinned golden snapshot, runs each workload in its own dedicated network, observes live capacity, enforces egress policy, rolls back untrusted code from snapshots, self-heals failures in a fresh microVM, live-migrates running environments between workers with `machine.move`, and proves cleanup against the Virtax API.

Four engines share one control plane:

| Engine | What it runs | Security policy | Highlights |
| --- | --- | --- | --- |
| **AgentForge** | Three-step AI agent loop (bootstrap workspace, generate with self-tests, package artifact) | Registry & API allowlist | Per-task isolated microVM, no shared state between agents |
| **FlashCI** | Ephemeral CI/CD pipelines (checkout, install, test, package) | CI allowlist | Clean microVM per run; a deliberate crash is recovered automatically |
| **VMShield** | Untrusted-code scans (`untrusted-pr`, `dependency-audit`, `secret-scan`, `container-image`, `iac-plan`) | Strict isolation (always) | Pre-execution snapshot, egress lock, untrusted VM destroyed, clean snapshot restored & boot-verified |
| **Forge Runtime** | General commands and batch jobs | Open / configurable | Raw `machine.exec` in a throwaway microVM with verified teardown |

![NexusForge overview](docs/overview.png)

## Quickstart

Requirements: Node.js 20+ (developed on v24), pnpm 9+ (developed on 11.20). No Docker, no database server, no Virtax account needed for the default demo.

```bash
pnpm install

# Development: API on :8787 + Vite dashboard on :5173 (proxies /api and /metrics)
pnpm dev

# Production-style: build the dashboard, then serve API + UI from :8787
pnpm build
pnpm start
```

Open <http://localhost:5173> in dev, or <http://localhost:8787> after `pnpm build && pnpm start`.

On first boot NexusForge runs in **Sandbox mode** using the official `virtax/testing` fake control plane in-process. It builds the golden snapshot from the `NF_BASE_IMAGE` OCI image, pins it across workers, and seeds a persistent `dev-sandbox` environment plus four demo workloads. This takes a few seconds; the dashboard shows an initialization banner until it is ready.

To run the signature proof from a terminal:

```bash
pnpm cli stress
```

Or press **Run 20-workload stress test** on the Overview or Stress Test page.

### Pointing at a live Virtax cluster

Copy `.env.example` to `.env` and set:

```bash
VIRTAX_API=https://your-virtax-endpoint
VIRTAX_API_KEY=your-api-key
```

NexusForge then calls `connect({ endpoint, apiKey })` instead of the in-process fake control plane. Every orchestration step is the same SDK code path. Live mode has not been exercised in this repository's test environment (no credentials were available), so treat it as the production target, not a verified deployment. See [What is real, modeled, and illustrative](#what-is-real-modeled-and-illustrative).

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
| `provision` | All 20 microVMs cold-started from the golden snapshot | Every workload reached `running` via `machine.until`; startup timings averaged |
| `isolation` | 20 workloads → 20 distinct dedicated networks, one member each | `network.members` read back per workload, compared to its machine |
| `parallel` | Workloads really ran concurrently | Peak active microVMs sampled from live state; threshold `min(10, maxConcurrent)` |
| `egress` | Firewall matches the assigned policy | `machine.get` reads back each network interface's egress config and compares it field by field with the policy |
| `failure` | Deliberate failure was detected | A lane failed on its first attempt with a non-zero exit and an error message |
| `recovery` | Failed workload was rebuilt automatically | A fresh microVM (new machine ID) was booted from the golden point, isolation re-verified, the plan re-run and exited 0 |
| `rollback` | VMShield restored from the pre-execution snapshot | Untrusted VM + boot disk removed, snapshot restored as a new machine, post-restore verify exec exited 0; all 5/5 |
| `cleanup` | Zero leaked resources | After the run, `machine.list`, `disk.list`, `network.list` and `point.list` are checked for every lane's resources, plus a sweep for any resource still carrying the `nexusforge.workload` label |

The finalized run is archived in SQLite with 8 checks, 20 lane records, a timeline, and a summary: success rate, avg/p50/p95/max cold start, avg execution and lane total, recovery time, peak concurrent microVMs / vCPU / memory, unique microVMs and networks booted, rollbacks verified, cleanup verified, per-engine breakdown, and total duration.

Representative sandbox result (fake control plane, simulated command timings):

```
20/20 completed · 8/8 checks passed · peak 20 concurrent microVMs · 30 vCPU / 30 GiB
avg cold start 115 ms · p95 148 ms · failure recovered in 20 ms · 5/5 rollbacks · 26 machines / 21 networks booted in total · cleanup verified
```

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
| Per-workload provisioning | `image.point` (resume from golden or saved point), `network.create`, `machine.create` (with `from`, `device.net`, `on: worker`, labels), `machine.until` (running), `machine.setEnvironment`, `machine.exec` (with abort signal, timeout and env) |
| Isolation & egress | `network.members` read-back, `machine.get` device egress comparison, per-policy egress rules (strict deny-all, registry allowlist, CI allowlist, open) |
| Observation | `cluster.version`, `cluster.totals`, `node.list`, `machine.list`, `disk.list`, `network.list`, `point.list`; host CPU/memory from node statistics when reported |
| VMShield rollback | `machine.capture` before untrusted execution, `machine.remove` (`{ disks: "boot" }`), `image.point` + new `network` + `machine.create` from the pre-execution point, `machine.until`, `machine.exec` with `NF_SPECIAL=verify-restore`, teardown |
| Environments | `machine.pause`, `machine.resume`, `machine.hibernate`, `machine.wake`, `machine.stop`, `machine.start`, live migration (`machine.move` with `to`, `heldStillAtMost` and `wait`, verified by `machine.get`), snapshot (`machine.capture` + `point.pin`), clone (create persistent env from a point), terminate (`machine.remove` + `disk.remove` + `network.remove`) |
| Verified cleanup | `machine.remove`, `disk.remove`, `network.remove`, `point.remove`, then `machine.list`, `disk.list`, `network.list`, `point.list` absence checks plus `nexusforge.workload` label sweep |

### Repository layout

```
server/                 Express + TypeScript control plane
  src/runtime.ts        Scheduler, workload pipeline, recovery, rollback, cleanup, env/template/settings ops, telemetry, stress orchestrator (~3.3k lines)
  src/plans.ts          Per-engine plans and command generation
  src/policies.ts       Egress/snapshot/rollback policies
  src/simulator.ts      Deterministic fake shell for sandbox exec
  src/db.ts             SQLite archive (node:sqlite) for settings, audit, stress runs
  src/bus.ts            Typed SSE event bus
  src/index.ts          REST API, SSE, Prometheus /metrics, static dashboard serving
web/                    React 19 + Vite + Tailwind v4 dashboard
  src/pages/            Overview, Workloads, Environments, StressTest, Security, Observability, Automation
  src/components/       Shell, shared UI primitives, New Workload modal, Workload drawer
  src/state/store.tsx   SSE-backed reducer store, toasts, global modals
cli/nexusforge.mjs      Zero-dependency CLI (stress, submit, workloads, status, metrics)
ops/                    Prometheus scrape config + alerting rules
docs/                   Screenshots
```

## The dashboard

| Page | What you can do |
| --- | --- |
| **Overview** | Live posture: active/completed workloads, avg cold start, allocated capacity, latest stress run scoreboard, recent workloads, cluster capacity bars, engine cards |
| **Workloads** | Filter by status, engine or origin; search; inspect any workload in a drawer (pipeline stages, logs, timings, isolation/egress/rollback evidence, security findings, machine specs); cancel or retry; submit new work |
| **Environments** | Persistent microVMs and retained workload environments; start/stop/pause/resume/hibernate/wake with strict phase transitions; live-migrate a running microVM to the least-loaded other worker (`machine.move`, same machine/disks/network); snapshot, clone, terminate; golden + snapshot template library |
| **Stress Test** | Launch the 20-workload proof; watch 20 live lane cards grouped by engine; 8 proof checks; measured results table; timeline; cleanup & rollback evidence; run history archived in SQLite |
| **Security** | VMShield chain of custody for the selected run; real isolation, egress read-back, snapshot, restore and boot-verify results; illustrative scanner findings; the four policies; evidence table |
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

NexusForge tries to be explicit about the boundary between the real Virtax substrate and the sandbox layers:

| Thing | Sandbox mode (default) | Live mode (target) |
| --- | --- | --- |
| Machines, boot disks, networks, points, lifecycle, exec calls | Real `virtax@0.1.19` SDK calls answered by the official `virtax/testing` fake control plane in-process | Real `virtax@0.1.19` SDK calls against `VIRTAX_API` |
| Golden snapshot, clones, environments, rollback, cleanup | Real control-plane objects created, read back and destroyed through the SDK | Same code path; not exercised here |
| Command output inside microVMs | Deterministic fake shell (`simulator.ts`); commands do not actually run | Real `machine.exec` output |
| Step timings (cold start, exec, recovery) | Simulated command durations in milliseconds; provisioning is in-process so it is not a real boot time | Real wall-clock timings |
| Host CPU / memory | Modeled from worker capacities, allocations and baseline load; labeled `modeled` in the UI and `nexusforge_host_metric_source` | `node.usage.cpu` / `node.memoryInUse` when the cluster reports them, otherwise modeled |
| Per-workload CPU / memory curves in the drawer | Modeled from engine profile and execution phase; labeled as modeled in the UI | Modeled (no guest metrics agent is attached) |
| VMShield scan findings (`NF-SEC-001…`) | Deterministic illustrative scanner output attached to the scan profile | Same illustrative findings around real execution |
| VMShield isolation, egress, snapshot, destroy, restore and boot-verify steps | Real SDK operations and read-backs | Real SDK operations and read-backs |
| 8 stress checks and cleanup verification | Computed from real SDK list/read calls and runtime state | Same |
| Environment live migration (`Migrate` button, `POST /api/environments/:id/migrate`, `pnpm cli migrate`) | Real `machine.move` call with `to`, `heldStillAtMost: 5000` and `wait: true`, followed by `machine.get` placement verification — answered by the official `virtax/testing` fake control plane (which moves the machine between workers and records the move) | Same SDK call path against a real cluster; not exercised here |
| Settings, audit trail, stress runs | Persisted in SQLite (`node:sqlite`); transient workloads, environments and templates are intentionally not restored on restart (in-flight stress runs are marked failed) | Same |

Not implemented, and not claimed: instant memory cloning, multi-host scheduling beyond Virtax's own `on:` placement, real SAST/SCA scanning engines behind VMShield's illustrative findings, and authentication/RBAC on the demo API. Live migration is wired to the real `machine.move` API and verified against the sandbox fake control plane; like every live-mode path, it has not been exercised against a physical cluster in this environment.

## CLI

The CLI talks to a running control plane over HTTP (default `http://localhost:8787`, override with `NEXUSFORGE_URL`). Zero dependencies.

```bash
pnpm cli status
pnpm cli workloads --limit 10
pnpm cli stress
pnpm cli submit --engine flashci --repo github.com/acme/storefront-api --branch main --fail-once
pnpm cli submit --engine vmshield --repo github.com/acme/platform-infra --scan-type untrusted-pr
pnpm cli submit --engine general --command "echo hello from a microVM && uname -sm"
pnpm cli migrate dev-sandbox                  # live-migrate to the least-loaded other worker
pnpm cli migrate dev-sandbox --to worker-3    # or name the target worker
pnpm cli metrics
```

Add `--json` to `stress`, `submit`, `workloads`, `status` or `migrate` for machine-readable output. `stress` exits non-zero unless every lane completed and all 8 checks passed; `submit` exits non-zero unless the workload completed. `migrate` with no environment argument lists running environments.

## API, SSE and metrics

Key REST endpoints (all JSON):

- `GET /api/health`, `GET /api/state` — health and the complete UI snapshot
- `GET /api/events` — server-sent events (`meta.updated`, `workload.updated`, `workload.removed`, `environment.updated`, `environment.removed`, `template.updated`, `template.removed`, `telemetry.updated`, `alert.created`, `alert.updated`, `alerts.cleared`, `audit.created`, `settings.updated`, `stress.updated`)
- `GET /api/workloads`, `POST /api/workloads`, `GET /api/workloads/:id`, `POST /api/workloads/:id/cancel`, `POST /api/workloads/:id/retry`
- `GET/POST /api/environments`, `POST /api/environments/:id/{start,stop,pause,resume,hibernate,wake,snapshot,clone,action,migrate}`, `DELETE /api/environments/:id` — `migrate` accepts an optional `{ "to": "worker-N" }` body; without it the least-loaded eligible other worker is chosen
- `GET /api/templates`, `POST /api/templates/:id/clone`, `DELETE /api/templates/:id`
- `GET /api/policies`, `GET/PUT/PATCH /api/settings`
- `GET /api/audit`, `GET /api/alerts`, `POST /api/alerts/clear`
- `POST /api/stress-test`, `GET /api/stress-test`, `GET /api/stress-test/latest`, `GET /api/stress-test/history`, `GET /api/stress-test/:id`
- `GET /metrics` — Prometheus exposition (workloads by status/engine, recoveries, live migrations, host CPU/memory/VMs and metric source, environments by phase, active alerts, stress last-run info, worker capacity, allocated vCPU, build info)

`ops/prometheus.yml` and `ops/alerting-rules.yml` contain a ready scrape config and alert rules built on these series.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | API + dashboard port |
| `VIRTAX_API` | unset | Virtax endpoint. Unset → Sandbox mode (`virtax/testing` in-process) |
| `VIRTAX_API_KEY` | unset | API key for live mode |
| `NF_BASE_IMAGE` | `docker.io/library/alpine:3.20` | OCI image used to build the golden snapshot |
| `NF_SEED` | `true` | Set `false` to skip the seed environment and demo workloads |
| `NF_DB_PATH` | `data/nexusforge.db` | SQLite archive for settings, audit and stress runs |

## Five-minute demo script

1. **Overview** — point out Sandbox badge and honest telemetry note; 4 engines, one control plane; cluster capacity across 3 workers.
2. **Stress Test → Run stress test** — 20 lane cards grouped by engine light up; `ci-checkout-v2` fails once, gets rebuilt in a fresh microVM; VMShield lanes restore from snapshots; the 8 checks flip to passed; cleanup shows 0 leaked resources.
3. Click the recovered lane (or any VMShield lane) — simulator logs, timings, isolation/egress read-backs, pre-snapshot and rollback evidence, before/after machine IDs.
4. **Workloads → New workload** — submit a VMShield strict scan or a Forge Runtime command with `fail once` enabled to show auto-recovery live; toggle auto-cleanup off and run a command to see a retained environment appear under **Environments**.
5. **Environments** — pause/resume/hibernate/wake `dev-sandbox`, snapshot, clone from template, terminate.
6. **Security** — VMShield chain of custody for the latest strict run alongside clearly labeled illustrative findings and the four policies.
7. **Observability** — CPU/memory spike during the stress run, allocated capacity, worker table, scrape preview.
8. **Automation** — change concurrency or scheduler strategy and save; show the audit trail and alerts; mention Prometheus via `GET /metrics` and `pnpm cli stress`.

## Credits

Built for the Virtax hackathon on top of [boxd-sh/virtax](https://github.com/boxd-sh/virtax) — the SDK that provides the microVM control plane, networking, snapshots, points and exec primitives this project orchestrates.
