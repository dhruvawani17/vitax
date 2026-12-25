# Benchmarks

**Status: no real-cluster benchmark has been collected yet (PENDING — blocked on cluster access and credentials).**

Sandbox timings (`NF_MODE=sandbox`, `virtax/testing` fake control plane) are
**simulated** and are not physical microVM measurements. They are useful only
to check that instrumentation works. Do not put sandbox timings in a live
benchmark table or demo slide claiming they are real VM numbers.

## What was observed locally (sandbox only — NOT physical)

The local `scripts/verify-sandbox.sh` run during preparation executed the full
20-workload sandbox proof and one sandbox benchmark cycle:

- 20/20 sandbox workloads completed, 8/8 checks passed, cleanup 20/20 verified
  (in-process fake control plane; guest execution simulated).
- Sandbox benchmark cycle `cleaned=true`, total ≈ 59 ms — this measures
  in-process fake-control-plane latency, **not** a microVM boot/exec/snapshot.

Local host: macOS arm64 (cannot host Virtax; `/dev/kvm` and Linux kernel ≥ 6.17
unavailable). This is not a benchmark host and is not reported as one.

## Live benchmark methodology (to run on the real cluster)

### Host and cluster metadata to record

Always attach these fields (from the actual Linux server/cluster, never guessed):

- Host OS + version, kernel (`uname -r`), architecture, CPU model/core count,
  RAM, KVM/nested-virt status, storage type/device, NIC/network topology.
- Virtax cluster build (`vx version` / `/api/health` `virtaxBuild`), worker
  count and per-worker CPU/RAM from `vx node list --json`.
- `NF_BASE_IMAGE` digest/tag, number of workers, whether the point was pinned.
- Sample count per row and whether the row is `live` or `sandbox`.
- Date/time (UTC) and NexusForge commit SHA.

### Phase definitions

Collected from NexusForge's real wall-clock timestamps around Virtax SDK calls:

| Phase | Source | What it covers |
| --- | --- | --- |
| Network create | `POST /api/benchmark` `networkMs` | `client.network.create` |
| VM provision / boot + resize | `benchmark.provisionMs`; workload `provisionMs`/`startupMs` | `point.get`, `image.point`, `machine.create`, `machine.until(running)`, `machine.resize` + `machine.get` shape verification (workload `provisionMs` also includes dedicated network creation) |
| First successful exec | `benchmark.execMs` | First `machine.exec` after boot/resize completing in guest |
| Snapshot capture | `benchmark.snapshotMs` | `machine.capture(..., { wait: true })` |
| Recovery | stress lane `recoveryMs` / `/api/state` workload `recoveryMs` | Failure detection → teardown → fresh VM from golden point → isolation/rollback re-verification → retried plan |
| Cleanup | `benchmark.cleanupMs`, workload `cleanupMs` | Machine/disk/point/network removal; benchmark `cleaned` is verified by absence `get` calls (missing errors) |
| Clone startup | workload started from restored/cloned point; `/api/environments/:id/clone` client-measured wall clock | Boot of a new machine from a point (golden or snapshot) |
| Migration | client wall clock around `POST /api/environments/:id/migrate` | `machine.move` with `wait`; placement verified by `machine.get`; only if ≥2 compatible workers exist |

### Commands

```bash
# Prerequisites: NexusForge started with NF_MODE=live; admin/operator token; vx/jq available.
export NEXUSFORGE_URL=http://localhost:8787
export NEXUSFORGE_TOKEN='<admin token>'

# 1) Single cycle: network → provision → first exec → snapshot → verified cleanup
pnpm cli benchmark
# or: curl -s -X POST -H "Authorization: Bearer $NEXUSFORGE_TOKEN" "$NEXUSFORGE_URL/api/benchmark" | jq

# 2) Concurrency scaling (1 first, then 2/5/10/20 ONLY if capacity permits).
# The driver checks free worker CPU/RAM and skips rows that do not fit.
node scripts/benchmark-live.mjs 1 2 5 10 20

# 3) 20-workload mixed-engine stress proof (also gives recovery + p50/p95 cold start)
pnpm cli stress
```

`scripts/benchmark-live.mjs` writes `reports/live-bench-<timestamp>.json`
containing the single cycle plus per-concurrency p50/p95/min/max/avg for
provision, execution, cleanup, total, recovery and the actual machine/network
IDs and worker placements. `reports/` is gitignored; copy the key evidence into
the tables below only after checking it is real live output.

### Phase 10 required live tables (fill with real data only)

**Host config:** `PENDING — missing Linux server + Virtax cluster credentials`
OS/kernel/CPU/RAM = PENDING, Virtax build = PENDING, workers = PENDING,
`NF_BASE_IMAGE` = PENDING, commit SHA = PENDING.

Single cycle (`POST /api/benchmark`):

| Sample | Network create | VM provision/boot+resize | First exec | Snapshot | Verified cleanup | Total |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING |

Repeat at least 5 times for p50/p95 of the single cycle if time permits; record
sample count per row.

Concurrency scaling (per-workload `provisionMs` / `executionMs` / `cleanupMs`,
p50 and p95; only run a count when capacity permits):

| Workloads (sample count) | Provision p50 / p95 | First exec/execution p50 / p95 | Cleanup p50 / p95 | Batch wall | Cleanup verified | Status |
| --- | --- | --- | --- | --- | --- | --- |
| 1 (n=?) | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING |
| 2 (n=?) | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING |
| 5 (n=?) | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING |
| 10 (n=?) | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING |
| 20 (n=?) | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING |

Recovery / rollback / clone / migration:

| Measurement | Samples | p50 | p95 | Evidence / notes |
| --- | --- | --- | --- | --- |
| Auto-recovery after non-zero exit (fresh microVM) | PENDING | PENDING | PENDING | stress lane with `failOnce`; new machine ID recorded |
| Strict VMShield snapshot restore + marker-absent boot verify | PENDING | PENDING | PENDING | 5 strict lanes in stress; `security.rolledBack=true` |
| Clone startup from a point | PENDING | PENDING | PENDING | environment clone / template clone |
| Live migration (`machine.move`) | PENDING | PENDING | PENDING | only if ≥2 compatible workers; record `movedFrom → movedTo` and compatible CPU model (arm64 needs same processor model) |

If the cluster cannot fit 2/5/10/20 concurrent workloads, record the row as
`SKIPPED — capacity: <free vs needed>` from `scripts/benchmark-live.mjs`; never
fabricate a number. If only one worker exists, record migration as
`SKIPPED — 1 worker`.

### Honesty rules

- Report live and sandbox results in separate tables; never mix them.
- Record sample count, host config and Virtax build with every table.
- A timing is only `live` if the server reports `mode=live` and the workload
  used a real `machineId` on a real worker with real guest output.
- Cleanup is only verified when absence checks/list reads confirm zero
  leaked machines, disks, networks and points; benchmark `cleaned` now requires
  absence reads for all four resource types.
