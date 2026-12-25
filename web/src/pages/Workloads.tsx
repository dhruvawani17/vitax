import { useMemo, useState } from "react";
import {
  Boxes,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Square,
  Zap,
} from "lucide-react";
import {
  Button,
  EmptyState,
  EngineIcon,
  IconButton,
  Panel,
  Pill,
  PolicyChip,
  Spinner,
  StatusPill,
} from "../components/ui";
import { api } from "../lib/api";
import { cn, errorMessage, fmtMbAsGb, fmtMs, timeAgo } from "../lib/format";
import { ACTIVE_STATUSES, ENGINE_META, ENGINES, TERMINAL_STATUSES } from "../lib/theme";
import type { Engine, Workload, WorkloadStatus } from "../lib/types";
import { useApp, useNow } from "../state/store";

type StatusFilter = "all" | "active" | "completed" | "failed" | "cancelled" | "recovered";
type OriginFilter = "all" | "user" | "seed" | "stress";

const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "completed", label: "Completed" },
  { value: "failed", label: "Failed" },
  { value: "recovered", label: "Recovered" },
  { value: "cancelled", label: "Cancelled" },
];

function matchesStatus(workload: Workload, filter: StatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "active") return ACTIVE_STATUSES.includes(workload.status);
  if (filter === "recovered") return workload.recoveries > 0;
  return workload.status === filter;
}

export function Workloads() {
  const { state, openNewWorkload, openWorkload, toast, refresh } = useApp();
  const now = useNow(2000);
  const [query, setQuery] = useState("");
  const [engineFilter, setEngineFilter] = useState<Engine | "all">("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [originFilter, setOriginFilter] = useState<OriginFilter>("all");
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const workloads = state?.workloads ?? [];
  const ready = state?.meta.status === "ready";

  const counts = useMemo(() => {
    const byStatus = (status: WorkloadStatus) => workloads.filter((w) => w.status === status).length;
    return {
      all: workloads.length,
      active: workloads.filter((w) => ACTIVE_STATUSES.includes(w.status)).length,
      completed: byStatus("completed"),
      failed: byStatus("failed"),
      cancelled: byStatus("cancelled"),
      recovered: workloads.filter((w) => w.recoveries > 0).length,
    };
  }, [workloads]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return workloads
      .filter((workload) => {
        if (engineFilter !== "all" && workload.engine !== engineFilter) return false;
        if (originFilter !== "all" && workload.origin !== originFilter) return false;
        if (!matchesStatus(workload, statusFilter)) return false;
        if (!term) return true;
        return (
          workload.name.toLowerCase().includes(term) ||
          workload.id.toLowerCase().includes(term) ||
          (workload.worker ?? "").toLowerCase().includes(term) ||
          (workload.machineId ?? "").toLowerCase().includes(term) ||
          workload.summary.toLowerCase().includes(term) ||
          workload.engine.toLowerCase().includes(term)
        );
      })
      .sort((a, b) => {
        const aActive = ACTIVE_STATUSES.includes(a.status) ? 1 : 0;
        const bActive = ACTIVE_STATUSES.includes(b.status) ? 1 : 0;
        if (aActive !== bActive) return bActive - aActive;
        return b.createdAt - a.createdAt;
      });
  }, [workloads, query, engineFilter, statusFilter, originFilter]);

  const doRefresh = async () => {
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  };

  const cancel = async (workload: Workload) => {
    setBusyId(workload.id);
    try {
      await api.cancelWorkload(workload.id);
      toast(`Cancel requested for ${workload.name}`, "info");
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setBusyId(null);
    }
  };

  const retry = async (workload: Workload) => {
    setBusyId(workload.id);
    try {
      const { workload: created } = await api.retryWorkload(workload.id);
      toast(`Retried as ${created.name}`, "success");
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {STATUS_FILTERS.map((filter) => (
            <button
              key={filter.value}
              type="button"
              onClick={() => setStatusFilter(filter.value)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium transition",
                statusFilter === filter.value
                  ? "border-teal-300/35 bg-teal-400/10 text-teal-100"
                  : "border-white/[0.07] bg-white/[0.02] text-forge-muted hover:border-white/20 hover:text-slate-100",
              )}
            >
              {filter.label}
              <span className="font-mono text-[10.5px] text-forge-faint">{counts[filter.value]}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <IconButton onClick={() => void doRefresh()} aria-label="Refresh state" title="Refresh">
            <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} />
          </IconButton>
          <Button variant="primary" size="sm" onClick={() => openNewWorkload()} disabled={!ready}>
            <Plus size={14} />
            New workload
          </Button>
        </div>
      </div>

      <Panel>
        <div className="flex flex-col gap-2.5 border-b border-white/[0.06] px-4 py-3 lg:flex-row lg:items-center">
          <div className="relative min-w-0 flex-1">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-forge-faint" />
            <input
              className="input pl-8"
              placeholder="Search name, id, worker, machine, summary…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg border border-white/[0.07] bg-black/20 p-0.5">
              <button
                type="button"
                onClick={() => setEngineFilter("all")}
                className={cn(
                  "rounded-md px-2.5 py-1.5 text-[11.5px] font-medium transition",
                  engineFilter === "all" ? "bg-white/[0.09] text-white" : "text-forge-muted hover:text-slate-100",
                )}
              >
                All engines
              </button>
              {ENGINES.map((engine) => {
                const meta = ENGINE_META[engine];
                const selected = engineFilter === engine;
                return (
                  <button
                    key={engine}
                    type="button"
                    onClick={() => setEngineFilter(engine)}
                    className={cn(
                      "rounded-md px-2 py-1.5 text-[11.5px] font-medium transition",
                      selected ? cn(meta.bg, meta.text) : "text-forge-muted hover:text-slate-100",
                    )}
                  >
                    {meta.label}
                  </button>
                );
              })}
            </div>
            <select
              className="select w-auto min-w-[132px] py-1.5 text-[12px]"
              value={originFilter}
              onChange={(event) => setOriginFilter(event.target.value as OriginFilter)}
              aria-label="Filter by origin"
            >
              <option value="all">All origins</option>
              <option value="user">Submitted by user</option>
              <option value="seed">Seed demos</option>
              <option value="stress">Stress lanes</option>
            </select>
          </div>
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            icon={Boxes}
            title={workloads.length === 0 ? "No workloads yet" : "No workloads match these filters"}
            body={
              workloads.length === 0
                ? "Submit an AI agent task, a CI pipeline, a VMShield scan or a raw command. NexusForge boots a disposable microVM from the golden snapshot, runs it, and tears it down."
                : "Try clearing the search box or switching engine/status filters."
            }
            action={
              workloads.length === 0 ? (
                <Button variant="primary" size="sm" onClick={() => openNewWorkload()} disabled={!ready}>
                  <Zap size={14} />
                  Submit a workload
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setQuery("");
                    setEngineFilter("all");
                    setStatusFilter("all");
                    setOriginFilter("all");
                  }}
                >
                  Clear filters
                </Button>
              )
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Workload</th>
                  <th>Engine</th>
                  <th>Status</th>
                  <th>Policy</th>
                  <th>Placement</th>
                  <th className="text-right">Cold start</th>
                  <th className="text-right">Exec</th>
                  <th className="text-right">Total</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((workload) => {
                  const meta = ENGINE_META[workload.engine];
                  const active = ACTIVE_STATUSES.includes(workload.status);
                  const terminal = TERMINAL_STATUSES.includes(workload.status);
                  const busy = busyId === workload.id;
                  return (
                    <tr key={workload.id} className="click-row" onClick={() => openWorkload(workload.id)}>
                      <td className="max-w-[340px]">
                        <div className="flex items-center gap-2.5">
                          <EngineIcon engine={workload.engine} size="sm" />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[12.5px] font-medium text-slate-100">{workload.name}</span>
                              {workload.origin !== "user" && (
                                <span className="shrink-0 rounded border border-white/10 bg-white/[0.03] px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-forge-faint">
                                  {workload.origin === "stress" ? "stress" : "seed"}
                                </span>
                              )}
                            </div>
                            <div className="truncate text-[10.5px] text-forge-faint">
                              {workload.id} · {workload.vcpu} vCPU · {fmtMbAsGb(workload.memoryMb)} · {timeAgo(workload.createdAt, now)}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <span className={cn("text-[11.5px] font-medium", meta.text)}>{meta.label}</span>
                      </td>
                      <td>
                        <div className="flex flex-wrap items-center gap-1">
                          <StatusPill status={workload.status} />
                          {workload.recoveries > 0 && (
                            <Pill className="border-amber-400/25 bg-amber-400/10 text-amber-200">
                              <RotateCcw size={10} />×{workload.recoveries}
                            </Pill>
                          )}
                          {workload.security?.rolledBack && (
                            <Pill className="border-emerald-400/20 bg-emerald-400/[0.07] text-emerald-200">restored</Pill>
                          )}
                        </div>
                      </td>
                      <td>
                        <PolicyChip policyId={workload.policyId} label={workload.policyName.split(" ")[0]} />
                      </td>
                      <td>
                        {workload.worker ? (
                          <div className="min-w-0">
                            <div className="font-mono text-[11.5px] text-slate-200">{workload.worker}</div>
                            <div className="font-mono text-[10px] text-forge-faint">
                              {workload.machineId ? workload.machineId.replace(/^mch_/, "mch_") : "—"}
                              {workload.ip ? ` · ${workload.ip}` : ""}
                            </div>
                          </div>
                        ) : (
                          <span className="text-[11.5px] text-forge-faint">
                            {workload.status === "queued" ? "waiting for slot" : "—"}
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap text-right font-mono text-[11.5px] text-slate-300">
                        {fmtMs(workload.startupMs ?? workload.provisionMs)}
                      </td>
                      <td className="whitespace-nowrap text-right font-mono text-[11.5px] text-slate-300">{fmtMs(workload.executionMs)}</td>
                      <td className="whitespace-nowrap text-right font-mono text-[11.5px] text-slate-300">
                        {terminal ? fmtMs(workload.totalMs) : fmtMs(now - workload.createdAt)}
                      </td>
                      <td>
                        <div className="flex items-center justify-end gap-1" onClick={(event) => event.stopPropagation()}>
                          {active && !workload.cancelRequested && (
                            <Button variant="danger" size="xs" onClick={() => void cancel(workload)} disabled={busy}>
                              {busy ? <Spinner className="h-3 w-3" /> : <Square size={10} />}
                              Cancel
                            </Button>
                          )}
                          {active && workload.cancelRequested && (
                            <span className="text-[10.5px] text-amber-200">cancelling…</span>
                          )}
                          {terminal && (
                            <Button variant="ghost" size="xs" onClick={() => void retry(workload)} disabled={busy || !ready}>
                              {busy ? <Spinner className="h-3 w-3" /> : <RefreshCw size={11} />}
                              Retry
                            </Button>
                          )}
                          {workload.status === "failed" && (
                            <ShieldAlert size={13} className="text-rose-300/70" />
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] px-4 py-2.5 text-[11px] text-forge-faint">
          <span>
            Showing {filtered.length} of {workloads.length} workloads · {counts.active} active · max {state?.settings.maxConcurrent ?? 24} concurrent
          </span>
          <span>Click any row to inspect stages, logs, telemetry and security evidence.</span>
        </div>
      </Panel>
    </div>
  );
}
