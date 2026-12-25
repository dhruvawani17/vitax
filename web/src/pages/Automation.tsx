import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Bell,
  BellOff,
  Check,
  ChevronDown,
  CircleCheckBig,
  Clock,
  Cpu,
  Gauge,
  Info,
  RotateCcw,
  Save,
  ScrollText,
  Search,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  Undo2,
  Workflow,
} from "lucide-react";
import {
  Button,
  EmptyState,
  Panel,
  PanelHeader,
  Pill,
  Spinner,
  Toggle,
} from "../components/ui";
import { api } from "../lib/api";
import { cn, errorMessage, fmtClock, fmtDateTime, timeAgo } from "../lib/format";
import { CATEGORY_TONE, STRATEGY_LABELS } from "../lib/theme";
import type { Alert, AuditEvent, Settings } from "../lib/types";
import { useApp, useNow } from "../state/store";

const SEVERITY_TONE: Record<Alert["severity"], { text: string; bg: string; border: string; dot: string }> = {
  critical: { text: "text-rose-300", bg: "bg-rose-400/10", border: "border-rose-400/25", dot: "bg-rose-400" },
  warning: { text: "text-amber-300", bg: "bg-amber-400/10", border: "border-amber-400/25", dot: "bg-amber-400" },
  info: { text: "text-sky-300", bg: "bg-sky-400/10", border: "border-sky-400/25", dot: "bg-sky-400" },
};

const AUDIT_SEVERITY_DOT: Record<AuditEvent["severity"], string> = {
  info: "bg-slate-500",
  success: "bg-emerald-400",
  warning: "bg-amber-400",
  critical: "bg-rose-400",
};

const AUDIT_CATEGORIES: (AuditEvent["category"] | "all")[] = ["all", "workload", "security", "environment", "template", "automation", "system"];

function RecoveryFlow() {
  const steps = [
    { label: "Step exits non-zero", icon: TriangleAlert },
    { label: "Destroy failed VM, disk & network", icon: Trash2 },
    { label: "Create fresh network", icon: ShieldCheck },
    { label: "Boot fresh VM from golden point", icon: Undo2 },
    { label: "Re-verify isolation & egress", icon: Check },
    { label: "Re-run the full plan", icon: RotateCcw },
  ];
  return (
    <div className="rounded-xl border border-white/[0.06] bg-black/20 px-3.5 py-3">
      <div className="mb-2.5 flex items-center gap-2">
        <Undo2 size={13} className="text-amber-300" />
        <span className="text-[11.5px] font-medium text-slate-200">Self-healing recovery flow</span>
        <span className="ml-auto text-[10.5px] text-forge-faint">triggered on execution failure</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-2">
        {steps.map((step, index) => {
          const Icon = step.icon;
          return (
            <span key={step.label} className="inline-flex items-center gap-1.5">
              {index > 0 && <span className="text-forge-faint/50">→</span>}
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.07] bg-white/[0.025] px-2 py-1 text-[10.5px] text-slate-300">
                <Icon size={10.5} className={index === 0 ? "text-rose-300" : index === steps.length - 1 ? "text-emerald-300" : "text-forge-faint"} />
                {step.label}
              </span>
            </span>
          );
        })}
      </div>
      <p className="mt-2.5 text-[10.5px] leading-relaxed text-forge-faint">
        A failure is only injected once per workload: the retried plan runs normally. Recovery is capped by{" "}
        <span className="font-medium text-slate-300">max recoveries</span>; after that the workload fails and is still cleaned up.
        VMShield rollback (destroy + restore from the pre-execution snapshot) is separate from recovery and always runs under the
        strict policy.
      </p>
    </div>
  );
}

function SettingRow({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-white/[0.06] py-3.5 first:pt-0 last:border-0 last:pb-0">
      <div className="min-w-0">
        <div className="text-[12.5px] font-medium text-slate-100">{title}</div>
        <p className="mt-0.5 text-[11.5px] leading-relaxed text-forge-muted">{description}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export function Automation() {
  const { state, toast, refresh } = useApp();
  const now = useNow(2000);
  const serverSettings = state?.settings;
  const [draft, setDraft] = useState<Settings | null>(serverSettings ?? null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [auditQuery, setAuditQuery] = useState("");
  const [auditCategory, setAuditCategory] = useState<(typeof AUDIT_CATEGORIES)[number]>("all");
  const [auditLimit, setAuditLimit] = useState(40);

  useEffect(() => {
    if (serverSettings && !dirty) setDraft(serverSettings);
  }, [serverSettings, dirty]);

  const alerts = state?.alerts ?? [];
  const audit = state?.audit ?? [];
  const workloads = state?.workloads ?? [];

  const patch = (next: Partial<Settings>) => {
    setDraft((current) => (current ? { ...current, ...next } : current));
    setDirty(true);
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const { settings } = await api.updateSettings(draft as unknown as Record<string, unknown>);
      setDraft(settings);
      setDirty(false);
      toast("Automation settings saved and applied to the scheduler", "success");
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setSaving(false);
    }
  };

  const reset = () => {
    if (serverSettings) {
      setDraft(serverSettings);
      setDirty(false);
    }
  };

  const activeAlerts = alerts.filter((alert) => !alert.resolvedAt).sort((a, b) => b.ts - a.ts);
  const resolvedAlerts = alerts.filter((alert) => alert.resolvedAt).sort((a, b) => b.ts - a.ts);
  const orderedAlerts = [...activeAlerts, ...resolvedAlerts];

  const clearAlerts = async () => {
    setClearing(true);
    try {
      const result = await api.clearAlerts();
      toast(result.cleared > 0 ? `Cleared ${result.cleared} alert(s)` : "No active alerts to clear", result.cleared > 0 ? "success" : "info");
      await refresh();
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setClearing(false);
    }
  };

  const filteredAudit = useMemo(() => {
    const term = auditQuery.trim().toLowerCase();
    return audit.filter((event) => {
      if (auditCategory !== "all" && event.category !== auditCategory) return false;
      if (!term) return true;
      return (
        event.action.toLowerCase().includes(term) ||
        event.detail.toLowerCase().includes(term) ||
        event.actor.toLowerCase().includes(term) ||
        (event.host ?? "").toLowerCase().includes(term)
      );
    });
  }, [audit, auditQuery, auditCategory]);

  const visibleAudit = filteredAudit.slice(0, auditLimit);

  const activeStress = (state?.stressRuns ?? []).some((run) => run.status === "running");
  const warnNoRecovery = draft ? !draft.autoRecovery : false;

  return (
    <div className="space-y-5">
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
        {/* Settings */}
        <Panel>
          <PanelHeader
            icon={Workflow}
            title="Autonomous recovery & lifecycle policy"
            subtitle="These settings apply immediately to newly scheduled work and to the live queue. Changes are persisted in SQLite and broadcast over SSE."
            action={
              <div className="flex items-center gap-2">
                {dirty && (
                  <Pill className="border-amber-400/25 bg-amber-400/10 text-amber-200" dot="bg-amber-400">
                    unsaved changes
                  </Pill>
                )}
                <Button variant="ghost" size="sm" onClick={reset} disabled={!dirty || saving}>
                  Reset
                </Button>
                <Button variant="primary" size="sm" onClick={() => void save()} disabled={!draft || !dirty || saving}>
                  {saving ? <Spinner className="h-3.5 w-3.5" /> : <Save size={13} />}
                  {saving ? "Saving…" : "Save changes"}
                </Button>
              </div>
            }
          />
          {!draft ? (
            <div className="px-5 pb-5 text-xs text-forge-muted">Loading settings…</div>
          ) : (
            <div className="space-y-4 px-5 pb-5">
              <div>
                <SettingRow
                  title="Auto-recovery"
                  description="When a step exits non-zero, destroy the failed microVM and network, boot a fresh microVM from the golden snapshot, re-verify isolation and re-run the plan."
                >
                  <Toggle
                    checked={draft.autoRecovery}
                    onChange={(value) => patch({ autoRecovery: value })}
                    label="Auto-recovery"
                  />
                </SettingRow>
                <SettingRow
                  title="Max recoveries per workload"
                  description="How many rebuild attempts are allowed before a failing workload is marked failed. Failures stop being injected after the first attempt."
                >
                  <input
                    type="number"
                    min={0}
                    max={5}
                    className="input w-[84px] text-right font-mono"
                    value={draft.maxRecoveries}
                    disabled={!draft.autoRecovery}
                    onChange={(event) => patch({ maxRecoveries: Math.max(0, Math.min(5, Math.round(Number(event.target.value) || 0))) })}
                  />
                </SettingRow>
                <SettingRow
                  title="Auto-cleanup"
                  description="After a workload finishes (or fails/cancels), destroy its microVM, boot disk, network and temporary snapshot, then confirm absence with Virtax list calls. Disable to retain finished workload environments for inspection."
                >
                  <Toggle
                    checked={draft.autoCleanup}
                    onChange={(value) => patch({ autoCleanup: value })}
                    label="Auto-cleanup"
                  />
                </SettingRow>
              </div>

              {warnNoRecovery && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-400/25 bg-amber-400/[0.07] px-3.5 py-2.5 text-[11.5px] leading-relaxed text-amber-100">
                  <TriangleAlert size={14} className="mt-0.5 shrink-0 text-amber-300" />
                  <span>
                    Auto-recovery is disabled: failing workloads will stop at exit 1 and stay in <strong>Failed</strong> with their
                    resources cleaned up. The 20-workload stress test's <strong>recovery</strong> proof requires auto-recovery, so its
                    recovery check will fail while this is off.
                  </span>
                </div>
              )}
              {!draft.autoCleanup && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-400/25 bg-amber-400/[0.07] px-3.5 py-2.5 text-[11.5px] leading-relaxed text-amber-100">
                  <TriangleAlert size={14} className="mt-0.5 shrink-0 text-amber-300" />
                  <span>
                    Auto-cleanup is disabled: finished user workloads will keep their microVM, disk and network alive (stress lanes
                    still force cleanup so the stress proof stays honest). Terminate retained environments from the Environments page.
                  </span>
                </div>
              )}

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-white/[0.06] bg-black/20 px-3.5 py-3">
                  <div className="mb-2 flex items-center gap-2">
                    <Gauge size={13} className="text-teal-300" />
                    <span className="text-[11.5px] font-medium text-slate-200">Concurrency limit</span>
                    <span className="ml-auto font-mono text-[12.5px] text-teal-200">{draft.maxConcurrent}</span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={64}
                    step={1}
                    value={draft.maxConcurrent}
                    onChange={(event) => patch({ maxConcurrent: Number(event.target.value) })}
                    className="w-full accent-teal-400"
                  />
                  <div className="mt-1 flex justify-between font-mono text-[10px] text-forge-faint">
                    <span>1</span>
                    <span>stress test needs ≥ 10 concurrent</span>
                    <span>64</span>
                  </div>
                </div>
                <div className="rounded-xl border border-white/[0.06] bg-black/20 px-3.5 py-3">
                  <div className="mb-2 flex items-center gap-2">
                    <Clock size={13} className="text-sky-300" />
                    <span className="text-[11.5px] font-medium text-slate-200">Default timeout</span>
                    <span className="ml-auto font-mono text-[12.5px] text-sky-200">{draft.defaultTimeoutSec}s</span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={600}
                    step={10}
                    value={draft.defaultTimeoutSec}
                    onChange={(event) => patch({ defaultTimeoutSec: Number(event.target.value) })}
                    className="w-full accent-sky-400"
                  />
                  <div className="mt-1 flex justify-between font-mono text-[10px] text-forge-faint">
                    <span>10s</span>
                    <span>passed to machine.exec via abort signal</span>
                    <span>600s</span>
                  </div>
                </div>
              </div>

              <div>
                <span className="label">Scheduler strategy</span>
                <div className="grid gap-2 sm:grid-cols-3">
                  {Object.entries(STRATEGY_LABELS).map(([key, meta]) => {
                    const selected = draft.schedulerStrategy === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => patch({ schedulerStrategy: key as Settings["schedulerStrategy"] })}
                        className={cn(
                          "rounded-xl border px-3 py-2.5 text-left transition",
                          selected
                            ? "border-teal-300/35 bg-teal-400/[0.08]"
                            : "border-white/[0.07] bg-white/[0.02] hover:border-white/20",
                        )}
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className={cn(
                              "inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border",
                              selected ? "border-teal-300 bg-teal-400/20" : "border-white/20",
                            )}
                          >
                            {selected && <span className="h-1.5 w-1.5 rounded-full bg-teal-300" />}
                          </span>
                          <span className={cn("text-[12.5px] font-medium", selected ? "text-white" : "text-slate-200")}>{meta.label}</span>
                        </div>
                        <p className="mt-1.5 text-[11px] leading-relaxed text-forge-muted">{meta.description}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-white/[0.06] bg-black/20 px-3.5 py-3">
                  <div className="mb-2 flex items-center gap-2">
                    <Cpu size={13} className="text-amber-300" />
                    <span className="text-[11.5px] font-medium text-slate-200">CPU alert threshold</span>
                    <span className="ml-auto font-mono text-[12.5px] text-amber-200">{draft.alertCpuThreshold}%</span>
                  </div>
                  <input
                    type="range"
                    min={30}
                    max={100}
                    step={1}
                    value={draft.alertCpuThreshold}
                    onChange={(event) => patch({ alertCpuThreshold: Number(event.target.value) })}
                    className="w-full accent-amber-400"
                  />
                  <p className="mt-1.5 text-[10.5px] leading-relaxed text-forge-faint">
                    Raises a warning alert when any worker&apos;s CPU utilization stays above this level.
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.06] bg-black/20 px-3.5 py-3">
                  <div className="mb-2 flex items-center gap-2">
                    <Gauge size={13} className="text-indigo-300" />
                    <span className="text-[11.5px] font-medium text-slate-200">Memory alert threshold</span>
                    <span className="ml-auto font-mono text-[12.5px] text-indigo-200">{draft.alertMemThreshold}%</span>
                  </div>
                  <input
                    type="range"
                    min={30}
                    max={100}
                    step={1}
                    value={draft.alertMemThreshold}
                    onChange={(event) => patch({ alertMemThreshold: Number(event.target.value) })}
                    className="w-full accent-indigo-400"
                  />
                  <p className="mt-1.5 text-[10.5px] leading-relaxed text-forge-faint">
                    Raises a warning alert when a worker&apos;s memory utilization stays above this level. Repeated samples do not
                    duplicate alerts.
                  </p>
                </div>
              </div>

              <RecoveryFlow />
            </div>
          )}
        </Panel>

        {/* Alerts */}
        <Panel className="flex flex-col">
          <PanelHeader
            icon={Bell}
            title="Alerts"
            subtitle="Failure, recovery, rollback and threshold notifications from the control plane."
            action={
              <Button variant="ghost" size="sm" onClick={() => void clearAlerts()} disabled={clearing || activeAlerts.length === 0}>
                {clearing ? <Spinner className="h-3.5 w-3.5" /> : <BellOff size={13} />}
                Clear active
              </Button>
            }
          />
          <div className="flex flex-wrap items-center gap-2 px-5 pb-3">
            <Pill className="border-rose-400/25 bg-rose-400/10 text-rose-200" dot="bg-rose-400">
              {activeAlerts.filter((alert) => alert.severity === "critical").length} critical
            </Pill>
            <Pill className="border-amber-400/25 bg-amber-400/10 text-amber-200" dot="bg-amber-400">
              {activeAlerts.filter((alert) => alert.severity === "warning").length} warning
            </Pill>
            <Pill className="border-white/10 bg-white/[0.04] text-slate-300">{resolvedAlerts.length} resolved</Pill>
          </div>
          <div className="max-h-[640px] flex-1 space-y-2 overflow-y-auto px-4 pb-4">
            {orderedAlerts.length === 0 ? (
              <EmptyState
                icon={BellOff}
                title="No alerts"
                body="Alerts appear here when a workload fails, recovers, rolls back, or when a host crosses your CPU/memory thresholds."
                className="py-12"
              />
            ) : (
              orderedAlerts.map((alert) => {
                const tone = SEVERITY_TONE[alert.severity];
                const resolved = Boolean(alert.resolvedAt);
                return (
                  <div
                    key={alert.id}
                    className={cn(
                      "rounded-xl border px-3.5 py-2.5 transition",
                      resolved ? "border-white/[0.06] bg-white/[0.015] opacity-65" : cn(tone.border, "bg-black/25"),
                    )}
                  >
                    <div className="flex items-start gap-2">
                      <span className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", resolved ? "bg-slate-600" : tone.dot)} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="text-[12.5px] font-medium text-slate-100">{alert.title}</span>
                          <span
                            className={cn(
                              "rounded border px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wider",
                              resolved ? "border-white/10 bg-white/[0.03] text-forge-faint" : cn(tone.border, tone.bg, tone.text),
                            )}
                          >
                            {resolved ? "resolved" : alert.severity}
                          </span>
                          <span className="ml-auto shrink-0 font-mono text-[10px] text-forge-faint" title={fmtDateTime(alert.ts)}>
                            {timeAgo(alert.ts, now)}
                          </span>
                        </div>
                        <p className="mt-1 break-words text-[11.5px] leading-relaxed text-forge-muted">{alert.message}</p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-forge-faint">
                          <span>source {alert.source}</span>
                          {alert.host && <span>host {alert.host}</span>}
                          {alert.resolvedAt && (
                            <span className="inline-flex items-center gap-1 text-emerald-300/70">
                              <CircleCheckBig size={10} /> resolved {timeAgo(alert.resolvedAt, now)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </Panel>
      </div>

      {/* Audit trail */}
      <Panel>
        <PanelHeader
          icon={ScrollText}
          title="Audit trail"
          subtitle="Every workload, security, environment, template and automation event is recorded in SQLite and streamed live."
          action={
            <span className="hidden items-center gap-1.5 text-[11px] text-forge-faint sm:inline-flex">
              <Clock size={12} /> {audit.length} events in memory · {filteredAudit.length} match
            </span>
          }
        />
        <div className="flex flex-col gap-2.5 border-b border-white/[0.06] px-4 pb-3 lg:flex-row lg:items-center">
          <div className="relative min-w-0 flex-1">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-forge-faint" />
            <input
              className="input pl-8"
              placeholder="Search audit events by action, detail, actor or host…"
              value={auditQuery}
              onChange={(event) => {
                setAuditQuery(event.target.value);
                setAuditLimit(40);
              }}
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {AUDIT_CATEGORIES.map((category) => {
              const tone = category === "all" ? null : CATEGORY_TONE[category];
              const selected = auditCategory === category;
              return (
                <button
                  key={category}
                  type="button"
                  onClick={() => {
                    setAuditCategory(category);
                    setAuditLimit(40);
                  }}
                  className={cn(
                    "rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium capitalize transition",
                    selected
                      ? tone
                        ? cn(tone.border, tone.bg, tone.text)
                        : "border-teal-300/35 bg-teal-400/10 text-teal-100"
                      : "border-white/[0.07] bg-white/[0.02] text-forge-muted hover:border-white/20 hover:text-slate-100",
                  )}
                >
                  {category}
                </button>
              );
            })}
          </div>
        </div>

        {visibleAudit.length === 0 ? (
          <EmptyState icon={ScrollText} title="No audit events match" body="Try a different category or search term." />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th className="w-[92px]">Time</th>
                  <th className="w-[118px]">Category</th>
                  <th>Event</th>
                  <th className="w-[130px]">Actor / host</th>
                </tr>
              </thead>
              <tbody>
                {visibleAudit.map((event) => {
                  const tone = CATEGORY_TONE[event.category] ?? CATEGORY_TONE.system;
                  return (
                    <tr key={event.id}>
                      <td className="whitespace-nowrap font-mono text-[11px] text-forge-muted" title={fmtDateTime(event.ts)}>
                        {fmtClock(event.ts)}
                      </td>
                      <td>
                        <span className={cn("chip border capitalize", tone.text, tone.bg, tone.border)}>
                          <span className={cn("h-1.5 w-1.5 rounded-full", AUDIT_SEVERITY_DOT[event.severity])} />
                          {event.category}
                        </span>
                      </td>
                      <td>
                        <div className="flex items-start gap-2">
                          <span className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", AUDIT_SEVERITY_DOT[event.severity])} />
                          <div className="min-w-0">
                            <div className="text-[12.5px] font-medium text-slate-100">{event.action}</div>
                            <div className="mt-0.5 break-words text-[11.5px] leading-relaxed text-forge-muted">{event.detail}</div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div className="text-[11.5px] text-slate-300">{event.actor}</div>
                        {event.host && <div className="font-mono text-[10.5px] text-forge-faint">{event.host}</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {filteredAudit.length > auditLimit && (
          <div className="flex items-center justify-center border-t border-white/[0.06] px-4 py-3">
            <Button variant="ghost" size="sm" onClick={() => setAuditLimit((current) => current + 40)}>
              <ChevronDown size={13} />
              Show more · {filteredAudit.length - auditLimit} remaining
            </Button>
          </div>
        )}
      </Panel>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[11px] text-forge-faint">
        <span className="inline-flex items-center gap-1.5">
          <Info size={12} /> Settings persist across restarts in SQLite; workloads and environments are intentionally transient.
        </span>
        {activeStress && (
          <span className="inline-flex items-center gap-1.5 text-amber-200/80">
            <Spinner className="h-3 w-3" /> Stress test running — stress lanes force cleanup and use auto-recovery for the recovery proof.
          </span>
        )}
        <span className="ml-auto inline-flex items-center gap-1.5">
          <ShieldCheck size={12} /> {workloads.reduce((sum, w) => sum + w.recoveries, 0)} automatic recoveries so far
        </span>
      </div>
    </div>
  );
}
