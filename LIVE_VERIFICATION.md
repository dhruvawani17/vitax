# Live Virtax Verification

**Status: live cluster verification is PENDING — no live results have been recorded yet.**

This document is the exact runbook for proving NexusForge against a real Virtax
cluster. Everything marked **PENDING** below requires a Linux host and Virtax
credentials that were not present in the environment where this repository was
prepared. Do not replace PENDING entries with fabricated IDs, timings, hostnames
or screenshots. Sandbox (`NF_MODE=sandbox`, `virtax/testing`) results are **not**
live verification.

## 0. What is verified locally (no live cluster required)

Run these from the repository root:

```bash
pnpm install
pnpm typecheck
pnpm build
scripts/test-mode-failfast.sh
scripts/verify-sandbox.sh
```

| Local check | Result | Meaning |
| --- | --- | --- |
| `pnpm typecheck` / `pnpm build` | PASS | Server and dashboard compile |
| `scripts/test-mode-failfast.sh` | PASS | Missing/invalid `NF_MODE` exits non-zero; live mode missing credentials or unreachable cluster exits non-zero without opening a listener and **without falling back to sandbox**; explicit sandbox works; token auth 401/403/200 enforced |
| `scripts/verify-sandbox.sh` | PASS | Explicit sandbox: health, auth, 20/20 workloads, 8/8 checks, cleanup 20/20, benchmark cleanup `cleaned=true` |

Local tooling state at preparation time:

- `vx 0.1.21` installed at `~/.local/bin/vx` (macOS arm64 client only).
- `jq-1.7.1` available.
- Node `v24.22.0`, pnpm `11.20.0`, Virtax TypeScript SDK `virtax@0.1.19`.
- Host is macOS (arm64): it **cannot** run a Virtax cluster (`/dev/kvm` and
  Linux kernel ≥ 6.17 are required). It can run the `vx` CLI and NexusForge.

## 1. Exact missing inputs (blockers)

| Input | Needed for | Status |
| --- | --- | --- |
| Authorized Linux server/host + SSH access (passwordless sudo) | Install Virtax cluster with `/dev/kvm` | **MISSING** — no server or SSH config was supplied; current host is macOS |
| `VIRTAX_API` (control API address, e.g. `10.0.0.10` or `https://api.example.com`) | Live mode cluster connection | **MISSING** |
| `VIRTAX_API_KEY` (operator API key; from `.virtax-state/api-key` or `vx key create`) | Live mode authentication | **MISSING** |
| CA certificate path (`NODE_EXTRA_CA_CERTS`) if the cluster uses its own CA | TLS verification | **MISSING / N/A until cluster exists** |
| `NF_LLM_API_KEY` (+ `NF_LLM_BASE_URL`, `NF_LLM_MODEL`) | Real AgentForge model loop (otherwise labelled deterministic fallback) | **MISSING** |
| A second compatible worker | Live migration test | **PENDING** (requires cluster with ≥2 workers) |
| Authorization to provision paid infrastructure | Creating a cloud server | **NOT GIVEN** — do not provision paid infrastructure without explicit approval |

Do not print `VIRTAX_API_KEY`, `NF_AUTH_TOKENS`, `NF_LLM_API_KEY`, or `.env`
contents in logs/screenshots/commits. `.env` is gitignored.

## 2. Official server / cluster requirements

From <https://docs.virtax.dev/setup/install>, `.../setup/install/one-server`,
and `.../setup/install/servers`:

- **OS/arch:** Debian, Fedora, or RHEL-family Linux on x86-64 or arm64, with
  systemd and glibc ≥ 2.34.
- **Kernel/KVM:** Linux kernel ≥ 6.17 (Ubuntu 24.04 needs the HWE kernel;
  Debian 13 cloud kernel lacks a required setting) and `/dev/kvm`. Cloud hosts
  need nested/bare-metal virtualization. arm64 hosts need 4 KiB pages and
  GICv2 or GICv3+ITS.
- **Access:** SSH user with passwordless sudo.
- **Storage:** the one-server installer uses host disk as the storage pool.
  Multi-server needs an NVMe-oF target and an S3-compatible bucket pool.
- **Host module:** worker nodes build/load `virtax_host.ko` through DKMS.
- **Network/ports:** control API 7400 (plain on the cluster network, or TLS
  via ingress DNS name), console 7480, ingress public port ranges (commonly
  30000–32767), DNS 53/80/443 only if DNS/hosts are configured. Check firewall
  forwarding and `rp_filter` settings as called out by the installer.
- **Client:** install `vx` on the workstation with
  `curl -fsSL https://storage.googleapis.com/virtax-releases/install-vx.sh | sh`.
  `vx` needs a bare control-node address/DNS name (port 7400, no `http://`,
  no port/path) or an `https://` DNS name served by TLS ingress. `http://` URLs
  are rejected by the SDK. If the cluster is remote, tunnel with
  `ssh -N -L 7400:10.0.0.10:7400 ubuntu@10.0.0.10` and use `VIRTAX_API=127.0.0.1`.

## 3. Phase 3 — install cluster, connect and verify with `vx`

**Run on an authorized Linux server** (single-node example):

```bash
curl -fsSL https://storage.googleapis.com/virtax-releases/install-virtax-install.sh | sh
./virtax-install init --example single-node
# edit cluster.toml: [cluster] ssh = "ubuntu@<server-ip>", host/pool settings, etc.
./virtax-install up cluster.toml --dry-run
./virtax-install up cluster.toml
# Keep .virtax-state/ private (mode 0700); add it to .gitignore; back it up.
```

Then on the workstation:

```bash
curl -fsSL https://storage.googleapis.com/virtax-releases/install-vx.sh | sh
vx version
vx --help
jq --version
export VIRTAX_API=10.0.0.10          # or https://api.example.com, or 127.0.0.1 via SSH tunnel
export VIRTAX_API_KEY="$(cat /path/to/.virtax-state/api-key)"
# If the cluster uses its own CA:
# export NODE_EXTRA_CA_CERTS=/path/to/.virtax-state/ca.pem
vx whoami
vx node list
```

Acceptance (record real output in `reports/`):

- [ ] Every worker is `serving`, `included`, `alive`; every node reports the
      same `BUILD`; `RULES` are present.
- [ ] At least one worker has enough CPU/RAM for the 20-workload proof
      (30 vCPU / 30 GiB requested across all lanes; `maxConcurrent` can be
      lowered for smaller clusters, but the stress proof needs capacity).
- [ ] `vx version` and `jq --version` recorded.

**Evidence (fill with real values only):**
`vx version = PENDING`, `cluster build = PENDING`, workers = PENDING, leader = PENDING.

## 4. Phase 4 — official live quickstart and strict live startup

Run the official quickstart on the real cluster to prove the substrate before
NexusForge (CLI form; mirrors <https://docs.virtax.dev/quickstart>):

```bash
NET=$(vx network create --name nf-quickstart-net --json | jq -r .id)
BOOT=$(vx disk from-image docker.io/library/busybox:1.37 --name nf-quickstart-boot --json | jq -r .id)
M=$(vx machine create "$BOOT" --name nf-quickstart --cpus 1 --memory 512M \
    --most-cpus 4 --most-memory 4G --net "eth0=$NET" --wait --json -- sh -c 'sleep 300' | jq -r .id)
vx machine exec "$M" -- uname -srm
vx machine exec "$M" -- cat /proc/meminfo
# cleanup exactly these resources (a machine must be stopped before removal):
vx machine stop "$M" --wait
vx machine remove "$M" --disks boot
vx network remove "$NET"
```

Acceptance:

- [ ] `vx machine exec` prints a real Linux kernel line from the microVM.
- [ ] `vx machine get "$M"` shows the requested CPU/memory and a real worker.
- [ ] Removed machine/disk/network are absent from `vx machine list`,
      `vx disk list`, `vx network list` (use `--json` + `jq`).

Then configure `.env` (never commit it) and start NexusForge in **strict live
mode**:

```bash
NF_MODE=live
VIRTAX_API=10.0.0.10
VIRTAX_API_KEY=...                    # never echo/log
NF_SEED=false
PORT=8787
NF_AUTH_TOKENS=<openssl rand -hex 32 output>:admin:dhruva
NF_LLM_API_KEY=...                    # only if you have a real key
NF_LLM_BASE_URL=https://api.openai.com/v1
NF_LLM_MODEL=gpt-4o-mini
NF_LLM_MAX_ITERATIONS=3
# if needed: NODE_EXTRA_CA_CERTS=/path/to/ca.pem
```

```bash
pnpm build
pnpm start
# in another terminal:
curl -s http://localhost:8787/api/health | jq
curl -s -H "Authorization: Bearer $NF_ADMIN_TOKEN" http://localhost:8787/api/state | jq '.meta'
```

Acceptance:

- [ ] `/api/health` returns `ok: true`, `mode: "live"`, `status: "ready"`.
- [ ] `/api/state` reports `meta.mode: "live"`, real `virtaxBuild`, host
      inventory from the real nodes, and `auth.enabled: true`.
- [ ] A deliberate bad live config (wrong endpoint/key, `NF_MODE=live` with
      no key) exits non-zero and does **not** listen or fall back to sandbox
      (`scripts/test-mode-failfast.sh` proves this locally; repeat conceptually
      with your real environment by unsetting a variable in a throwaway shell).

## 5. Phase 5 — configuration and authentication on the live server

```bash
export NEXUSFORGE_URL=http://localhost:8787
# export NEXUSFORGE_TOKEN="$(...)"   # admin token from NF_AUTH_TOKENS

# Public health stays readable; state requires auth:
curl -s -o /dev/null -w '%{http_code}\n' "$NEXUSFORGE_URL/api/state"          # expect 401
curl -s -H "Authorization: Bearer $NEXUSFORGE_TOKEN" "$NEXUSFORGE_URL/api/state" | jq '.auth' # admin
```

- [ ] Viewer token can GET but receives 403 on POST workload.
- [ ] Operator token can submit workloads/environments and run benchmark/stress.
- [ ] Admin token can update `PUT /api/settings`.
- [ ] `.env` is absent from `git status`/git history; no secrets printed.

## 6. Phase 6 — verify real engines and observability

The repository's four engines are **AgentForge**, **FlashCI**, **VMShield**,
and **Forge Runtime**; there is no component named "VirtScope" in this codebase.
Observability ("VirtScope"-style telemetry) is the **Observability page + SSE
telemetry + Prometheus `/metrics`** surface. Do not claim a VirtScope engine
exists; verify the actual observability surface.

Use the reproducible runner for core checks:

```bash
export NF_MODE=live
export VIRTAX_API=... VIRTAX_API_KEY=...
export NEXUSFORGE_URL=http://localhost:8787 NEXUSFORGE_TOKEN=...
scripts/verify-live.sh            # live health/auth + real workload + isolation/egress + benchmark
scripts/verify-live.sh --full     # + FlashCI, VMShield rollback, AgentForge, 20-workload stress, migration
```

If you need to run individual workloads deterministically (all use the admin
token), submit and inspect via CLI:

```bash
pnpm cli submit --engine general --policy strict --name live-core \
  --command 'set -e; echo NF_LIVE_OK; uname -srm; nproc; grep MemTotal /proc/meminfo; id -u'
pnpm cli submit --engine flashci --name live-flashci
pnpm cli submit --engine vmshield --name live-vmshield --policy strict
pnpm cli submit --engine agentforge --name live-agentforge \
  --task 'Write merge_sorted(a, b) with tests for empty, duplicate and negative values'
```

Engine acceptance criteria (record real evidence JSON in `reports/`):

| Engine | Required live evidence |
| --- | --- |
| **Forge Runtime** | `status=completed`, `exitCode=0`, real `uname`/`/proc/meminfo` in logs, shape check `passed`, dedicated network with one member, all security checks passed, cleanup stage `done`; no `[sandbox]` markers |
| **FlashCI** | Real guest output from clone/fixture, install/test/build stages, artifact path produced, exit 0, cleanup done; deliberate `--fail-once` lane exits non-zero first then recovers in a **new** machine ID |
| **VMShield** | Strict deny-all egress verified by read-back + active in-guest probe, pre-execution snapshot captured, untrusted VM removed, restored machine boot-verified with marker absent, `security.rolledBack=true`, findings have `source: "guest-scan"` (not `modeled`), cleanup done |
| **AgentForge** | With a real LLM key: `agent.fallback=false`, model name from `NF_LLM_MODEL`, `agent.iterations >= 1`, guest Python tests executed (`agent.ranInGuest=true`); without a key it must be labelled deterministic fallback — do not claim model verification |
| **Observability (VirtScope-style)** | `/api/state` hosts use real Virtax node stats where reported (`cpuSource/memSource`), `/api/events` streams live updates during a run, `/metrics` exposes workload/host/cleanup/stress series; state `meta.telemetryNote` states per-workload guest CPU/mem curves are modeled (no guest metrics agent) |

`scripts/verify-live.sh` verifies the core Forge Runtime probe and benchmark;
`--full` adds the other engines, stress proof and (when ≥2 workers) migration.

## 7. Phase 7 — isolation, resource enforcement and controlled endpoints

Config read-back alone is not proof. For each item capture both the Virtax API
read-back and an active in-guest result:

1. **CPU/RAM allocation:** compare requested shape with `machine.get`
   (`shape.cpus`, `shape.memory`) and with the guest view inside the microVM:
   `nproc` and `/proc/meminfo` `MemTotal` (Linux may show slightly less than
   the assigned MiB due to kernel reservation; verify it is consistent with the
   assigned size, not the builder's 512 MiB/1024 MiB baseline). NexusForge
   resizes points to the requested shape and stops/starts when shrinking below
   the start size, then fails if `machine.get` reports a mismatch or pending
   shrink.
2. **Egress policy enforcement:** the runtime runs an active probe inside every
   guest (`EGRESS_PROBE_SCRIPT` → `NF_PROBE tcp443|dns53|tcp22=reachable|blocked`)
   and compares observed reachability with the policy allow rules. For a
   controlled endpoint test, run from inside two reviewed workloads:
   - strict: `wget -T 4 https://example.com`, DNS `nslookup`, `nc` to port 22
     must all be blocked; a listener in another machine must be unreachable.
   - registry: TCP 443 + UDP 53 allowed; SSH/tcp22 blocked.
   - ci: TCP 443/22/9418 + DNS allowed; other ports blocked.
   - open: unrestricted.
   Record actual commands/exit codes, not just the firewall JSON.
3. **Cross-network isolation:** create two single-member networks/machines;
   start a listener in machine A (`nc -l -p 9000` where supported) and attempt
   a connection from machine B on each network. Same-network traffic should
   work; machines on different networks must not reach each other. Remove both
   machines/networks afterward and verify absence.
4. **Cleanup:** after every test use `vx machine list --json`, `vx disk list
   --json`, `vx network list --json`, `vx point list --json` (or the runtime's
   list reads) to confirm no test resources remain.

**Status: PENDING** — requires real cluster credentials and a controlled target.

## 8. Phase 9 — recovery, failure and cleanup tests

Run these against a real cluster using idempotent commands only; never re-run
non-idempotent side effects automatically. For each case record whether the
runtime recovers, bounds retries, preserves idempotency, and cleans up:

| Case | How to exercise | Required observation |
| --- | --- | --- |
| Non-zero exit | Submit a general command `sh -c 'echo fail >&2; exit 7'` with recovery enabled; or `failOnce` lane | Failure detected with exit code; retry only when configured; bounded by `maxRecoveries` (0–5); new machine ID on recovery; no infinite loop |
| Timeout | Submit a command exceeding `timeoutSec` (e.g. `sleep 600`, timeout 10) | Workload fails/cancels within bound; `machine.exec` abort/timeout handled; resources cleaned; no retry beyond bound |
| Cancellation | Submit a long-running idempotent command, then `POST /api/workloads/:id/cancel` or `pnpm cli` cancel endpoint | Cancel aborts execution, status `cancelled`, cleanup runs, zero leaked resources |
| Provisioning failure | Use a deliberately impossible/invalid request in a throwaway environment (or force a network/worker shortage with operator coordination) | Workload transitions to failed, error surfaced, partial resources tracked and removed, no orphan disk/network |
| Cleanup failure | Simulate in a controlled test only (e.g. hold a resource busy or inject failure in a test build); observe cleanup retries/conflict handling | No silent success; `statusReason` reports cleanup incomplete; leak is visible in cleanup verification |
| Snapshot restoration failure | Inject failure in restore point path (test build) or delete/interfere with the pre-snapshot in a controlled test | Rollback failure reported, not marked verified; no claim of restored marker absence |
| Bounded retries | Configure `maxRecoveries=2`, submit a workload that always crashes | At most 2 recoveries (3 attempts), then failed; repeated side-effect command not replayed beyond bound |

Current implementation notes to validate live: recovery recreates a fresh
microVM/network/disk from the golden point and re-runs verification; strict
rollback removes the untrusted VM, restores from the pre-execution point,
re-runs a marker-absence check, and only then marks `rolledBack=true`; cleanup
tracks touched machine/disk/network/point resources and verifies absence via
list/get calls. **These paths have been exercised only in sandbox locally in
this environment and are PENDING live.**

## 9. Phase 10 — benchmarks

See [BENCHMARKS.md](BENCHMARKS.md). Run `scripts/verify-live.sh` (benchmark
section) and `pnpm cli benchmark` against the live cluster, plus 1/2/5/10/20
workloads only if capacity allows. Never report sandbox timings as real VM
measurements.

## 10. Phase 11 — final report template

Fill only with observed data:

```text
Commit SHA: <sha>
Tests: pnpm typecheck [pass/fail]; pnpm build [pass/fail]; scripts/test-mode-failfast.sh [pass/fail]; scripts/verify-sandbox.sh [pass/fail]
Real cluster verified: yes/no
  Cluster build: <build> | workers: <names/count> | leader: <name>
  Live workload ID(s): <ids> | machine ID(s): <ids> | network ID(s): <ids>
  Isolation/egress evidence: <observed results + report paths>
  Recovery cases: <pass/fail per case> | cleanup evidence: <0 leaks via which reads>
  Benchmarks: <1/2/5/10/20 tables in BENCHMARKS.md>
  AgentForge model: <model/iterations or "fallback — no LLM key">
  Migration: <movedFrom → movedTo or "skipped — <n> workers">
Simulated/sandbox only: <list>
Blockers: <missing inputs/why not live>
URLs: http://localhost:8787 (dashboard/API), /metrics, /api/events
Commands: pnpm build && pnpm start; scripts/verify-live.sh [--full]
```

## 11. Three-minute demo instructions

### Live-cluster demo (when the blocked inputs are supplied)

Pre-demo: cluster running, NexusForge started with `NF_MODE=live` and admin
token; `.env` not shown; clear old test resources; `NF_SEED=false` so the
dashboard shows only real work.

1. **0:00–0:25 Overview** — confirm the Live Cluster badge and real Virtax build;
   point out real worker inventory/capacity from `vx node list`, and the honest
   telemetry note (per-workload CPU/mem curves are modeled; host stats from
   Virtax).
2. **0:25–1:20 Run the signature proof** — press **Run 20-workload stress
   test** (or `pnpm cli stress`). Show lanes grouping by engine, the injected
   FlashCI failure recovering in a fresh microVM, VMShield lanes snapshotting
   and rolling back, and the 8 checks including active egress probe and cleanup
   verified against Virtax list calls. Optionally open **Security** to show
   strict isolation evidence and `guest-scan` findings.
3. **1:20–1:50 Benchmark** — run `pnpm cli benchmark` and show live network,
   provision/resize, first exec, snapshot and verified-cleanup milliseconds;
   stress that these are live measurements, unlike sandbox.
4. **1:50–2:25 Environments / recovery** — open **Environments**, show a real
   persistent microVM (`dev-sandbox` or one created for the demo), live-migrate
   it with `pnpm cli migrate <name>` (if ≥2 workers), and show the audit trail
   and machine placement read-back. If time, submit an idempotent command with
   `fail once` to show recovery.
5. **2:25–3:00 Observability & Automation** — show live SSE metrics, worker
   table, Prometheus `/metrics`, settings (concurrency/scheduler), and audit
   events. Close with `scripts/verify-live.sh` evidence saved under `reports/`
   and the cleanup/zero-leak result.

### Sandbox fallback demo (explicit, clearly labelled, not live proof)

If no live cluster is available at demo time, run with `NF_MODE=sandbox` and
state up front: **"This is the official in-process Virtax fake control plane;
guest execution and timings are simulated. Live verification is pending real
cluster credentials."** Follow the five-minute sandbox script in README and
highlight the sandbox badges/labels. Never present sandbox results as physical
microVM measurements.
