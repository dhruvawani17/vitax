import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowUpRight,
  Camera,
  CircleCheckBig,
  Clock,
  Globe,
  Info,
  Lock,
  Network,
  ScanLine,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  Undo2,
  Zap,
} from "lucide-react";
import {
  Button,
  CheckMark,
  EngineIcon,
  Panel,
  PanelHeader,
  Pill,
  PolicyChip,
  ProgressBar,
  StatCard,
  StatusPill,
} from "../components/ui";
import { cn, fmtDateTime, timeAgo } from "../lib/format";
import { ENGINE_META, EGRESS_MODE_LABEL, POLICY_TONE, describeEgressRule, policyDefaultsFor } from "../lib/theme";
import type { SecurityCheck, Workload } from "../lib/types";
import { useApp, useNow } from "../state/store";

function checkByName(workload: Workload | undefined, term: string): SecurityCheck | undefined {
  if (!workload?.security) return undefined;
  return workload.security.checks.find((check) => check.name.toLowerCase().includes(term));
}

const SEVERITY_TONE: Record<string, string> = {
  critical: "text-rose-300 bg-rose-400/10 border-rose-400/25",
  high: "text-orange-300 bg-orange-400/10 border-orange-400/25",
  medium: "text-amber-300 bg-amber-400/10 border-amber-400/25",
  low: "text-sky-300 bg-sky-400/10 border-sky-400/25",
  info: "text-slate-300 bg-slate-400/10 border-slate-400/20",
};

function ChainStep({
  index,
  title,
  detail,
  state,
  icon: Icon,
  last,
}: {
  index: number;
  title: string;
  detail: string;
  state: "done" | "pending" | "failed" | "skipped";
  icon: typeof Network;
  last?: boolean;
}) {
  const tone =
    state === "done"
      ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-200"
      : state === "failed"
        ? "border-rose-400/25 bg-rose-400/10 text-rose-200"
        : state === "skipped"
          ? "border-white/10 bg-white/[0.03] text-forge-faint"
          : "border-amber-400/25 bg-amber-400/10 text-amber-200";
  return (
    <div className="relative flex gap-3 pb-4 last:pb-0">
      {!last && <span className="absolute left-[15px] top-8 h-[calc(100%-26px)] w-px bg-gradient-to-b from-white/15 to-white/5" />}
      <span className={cn("relative z-10 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border", tone)}>
        <Icon size={14} strokeWidth={2.2} />
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-mono text-[10px] text-forge-faint">STEP {String(index).padStart(2, "0")}</span>
          <span className="text-[12.5px] font-medium text-slate-100">{title}</span>
          {state === "done" && <CheckMark passed size={12} />}
          {state === "failed" && <CheckMark passed={false} size={12} />}
          {state === "pending" && (
            <span className="rounded border border-amber-400/20 bg-amber-400/[0.06] px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-amber-200">
              pending
            </span>
          )}
        </div>
        <p className="mt-0.5 break-words text-[11.5px] leading-relaxed text-forge-muted">{detail}</p>
      </div>
    </div>
  );
}

export function Security() {
  const { state, openWorkload } = useApp();
  const navigate = useNavigate();
  const now = useNow(2500);

  const workloads = state?.workloads ?? [];
  const policies = state?.policies ?? [];

  const stats = useMemo(() => {
    const provisioned = workloads.filter((w) => w.security);
    const isolated = provisioned.filter((w) => checkByName(w, "dedicated")?.passed).length;
    const egressOk = provisioned.filter((w) => w.security?.egressVerified).length;
    const rolledBack = workloads.filter((w) => w.security?.rolledBack).length;
    const strictRuns = workloads.filter((w) => w.policyId === "strict").length;
    const shield = workloads.filter((w) => w.engine === "vmshield");
    const snapshots = workloads.filter((w) => w.security?.preSnapshotId).length;
    return { provisioned: provisioned.length, isolated, egressOk, rolledBack, strictRuns, shield, snapshots };
  }, [workloads]);

  const shieldWorkloads = useMemo(
    () => workloads.filter((w) => w.engine === "vmshield").sort((a, b) => b.createdAt - a.createdAt),
    [workloads],
  );
  const featuredShield =
    shieldWorkloads.find((w) => w.security?.rolledBack) ?? shieldWorkloads.find((w) => w.security) ?? shieldWorkloads[0];
  const featuredChecks = featuredShield?.security?.checks ?? [];

  const networkCheck = checkByName(featuredShield, "dedicated");
  const egressCheck = checkByName(featuredShield, "egress");
  const snapshotCheck = checkByName(featuredShield, "snapshot");
  const destroyedCheck = checkByName(featuredShield, "destroyed");
  const restoredCheck = checkByName(featuredShield, "restored");
  const cleanupStage = featuredShield?.stages.find((stage) => stage.key === "cleanup");
  const execStage = featuredShield?.stages.find((stage) => stage.key === "execute");

  const stateOf = (check: SecurityCheck | undefined): "done" | "pending" | "failed" | "skipped" => {
    if (!featuredShield) return "pending";
    if (!check) {
      if (!featuredShield.security) return "pending";
      return featuredShield.status === "failed" ? "failed" : "skipped";
    }
    return check.passed ? "done" : "failed";
  };

  const evidence = useMemo(
    () =>
      [...workloads]
        .filter((w) => w.security)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 14),
    [workloads],
  );

  const findings = featuredShield?.findings ?? [];
  const readbackOk = stats.isolated + stats.egressOk;
  const readbackTotal = stats.provisioned * 2;

  return (
    <div className="space-y-5">
      <section className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard
          label="Isolation verified"
          value={`${stats.isolated}/${stats.provisioned}`}
          hint="microVMs on dedicated networks with exactly one member, read back via network.members"
          icon={Network}
          accent="text-emerald-300"
        />
        <StatCard
          label="Egress policy matches"
          value={`${stats.egressOk}/${stats.provisioned}`}
          hint="net0 egress rules read from Virtax and compared against the assigned policy"
          icon={Lock}
          accent="text-sky-300"
        />
        <StatCard
          label="Rollbacks verified"
          value={stats.rolledBack}
          hint={`${stats.snapshots} pre-execution snapshots captured before code ran`}
          icon={Undo2}
          accent="text-teal-300"
        />
        <StatCard
          label="Strict policy runs"
          value={stats.strictRuns}
          hint="VMShield always runs strict: deny-all egress + snapshot + rollback"
          icon={ShieldCheck}
          accent="text-amber-300"
        />
      </section>

      {/* Chain of custody + featured shield */}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <Panel>
          <PanelHeader
            icon={ShieldCheck}
            title="VMShield chain of custody"
            subtitle={
              featuredShield
                ? `Most recent VMShield run · ${featuredShield.name}`
                : "No VMShield workload has run yet. Use the button below to watch the full chain."
            }
            action={
              featuredShield ? (
                <div className="flex items-center gap-2">
                  <StatusPill status={featuredShield.status} />
                  <Button variant="ghost" size="xs" onClick={() => openWorkload(featuredShield.id)}>
                    Inspect <ArrowUpRight size={11} />
                  </Button>
                </div>
              ) : undefined
            }
          />
          <div className="px-5 pb-5">
            {!featuredShield || !featuredShield.security ? (
              <div className="rounded-xl border border-dashed border-white/10 px-4 py-8 text-center">
                <p className="text-xs leading-relaxed text-forge-muted">
                  Run a VMShield workload or the 20-workload stress test to generate real chain-of-custody evidence: dedicated
                  network, egress read-back, pre-run snapshot, destroy, restore-from-snapshot boot check and verified cleanup.
                </p>
                <Button variant="primary" size="sm" className="mt-3" onClick={() => navigate("/stress-test")}>
                  <Zap size={13} /> Run stress test
                </Button>
              </div>
            ) : (
              <>
                <div className="mb-3 grid grid-cols-2 gap-2 rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2.5 text-[11px] sm:grid-cols-4">
                  <div>
                    <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">Untrusted VM</div>
                    <div className="mt-0.5 font-mono text-slate-200">{featuredShield.initialMachineId ?? featuredShield.machineId ?? "—"}</div>
                  </div>
                  <div>
                    <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">Pre-snapshot</div>
                    <div className="mt-0.5 font-mono text-slate-200">{featuredShield.security.preSnapshotId ?? "—"}</div>
                  </div>
                  <div>
                    <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">Restored VM</div>
                    <div className="mt-0.5 font-mono text-slate-200">{featuredShield.restoreMachineId ?? featuredShield.machineId ?? "—"}</div>
                  </div>
                  <div>
                    <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">Network</div>
                    <div className="mt-0.5 font-mono text-slate-200">{featuredShield.networkId ?? "—"}</div>
                  </div>
                </div>
                <div>
                  <ChainStep
                    index={1}
                    icon={Network}
                    title="Dedicated network with zero peers"
                    state={stateOf(networkCheck)}
                    detail={
                      networkCheck?.detail ??
                      `Dedicated Virtax network ${featuredShield.networkId ?? ""} created for this single microVM.`
                    }
                  />
                  <ChainStep
                    index={2}
                    icon={Lock}
                    title="Strict egress firewall read back"
                    state={stateOf(egressCheck)}
                    detail={
                      egressCheck?.detail ??
                      "net0 egress configuration was read back from the Virtax API and compared with the strict deny-all policy."
                    }
                  />
                  <ChainStep
                    index={3}
                    icon={Camera}
                    title="Pre-execution snapshot captured"
                    state={stateOf(snapshotCheck)}
                    detail={
                      snapshotCheck?.detail ??
                      "client.machine.capture(..., { wait: true }) freezes a clean copy of the boot disk before untrusted code runs."
                    }
                  />
                  <ChainStep
                    index={4}
                    icon={ScanLine}
                    title="Untrusted code executes inside the microVM"
                    state={execStage?.status === "done" ? "done" : execStage?.status === "failed" ? "failed" : execStage?.status === "active" ? "pending" : "pending"}
                    detail={
                      execStage?.detail ??
                      "Planned three-step scan command runs through machine.exec against the guest agent. Scan output is illustrative; isolation is enforced by Virtax networking and the KVM boundary."
                    }
                  />
                  <ChainStep
                    index={5}
                    icon={Undo2}
                    title="Untrusted microVM destroyed, clean snapshot restored"
                    state={stateOf(destroyedCheck) === "failed" || stateOf(restoredCheck) === "failed" ? "failed" : stateOf(destroyedCheck) === "done" && stateOf(restoredCheck) === "done" ? "done" : "pending"}
                    detail={
                      destroyedCheck && restoredCheck
                        ? `${destroyedCheck.detail} ${restoredCheck.detail}`
                        : "The original microVM and boot disk are removed, then a fresh VM boots from the pre-execution point and runs a boot verification command."
                    }
                  />
                  <ChainStep
                    index={6}
                    icon={Trash2}
                    title="Restored microVM, disk, network and snapshot destroyed"
                    state={cleanupStage?.status === "done" ? "done" : cleanupStage?.status === "skipped" ? "skipped" : cleanupStage?.status === "failed" ? "failed" : "pending"}
                    detail={
                      cleanupStage?.detail ??
                      "Safe removal helpers delete the restored VM, its boot disk, the dedicated network and the temporary snapshot, verifying each step."
                    }
                    last
                  />
                </div>
              </>
            )}
          </div>
        </Panel>

        <div className="space-y-5">
          <Panel>
            <PanelHeader
              icon={ScanLine}
              title="Scan findings"
              subtitle={
                featuredShield
                  ? `${featuredShield.name} · ${featuredShield.summary}`
                  : "Scanner output appears after a VMShield run"
              }
            />
            <div className="space-y-2 px-5 pb-5">
              {findings.length === 0 ? (
                <p className="rounded-xl border border-dashed border-white/10 px-4 py-6 text-center text-xs text-forge-muted">
                  No findings yet for a completed VMShield run.
                </p>
              ) : (
                findings.map((finding) => (
                  <div key={finding.id} className="rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={cn("chip border", SEVERITY_TONE[finding.severity])}>{finding.severity}</span>
                      <span className="min-w-0 flex-1 text-[12.5px] font-medium text-slate-100">{finding.title}</span>
                      <span className="font-mono text-[10px] text-forge-faint">
                        {finding.id} · {finding.source === "guest-scan" ? "guest scanner" : "modeled (sandbox)"}
                      </span>
                    </div>
                    <p className="mt-1.5 text-[11.5px] leading-relaxed text-forge-muted">{finding.detail}</p>
                  </div>
                ))
              )}
              <p className="flex items-start gap-1.5 pt-1 text-[10.5px] leading-relaxed text-forge-faint">
                <Info size={11} className="mt-0.5 shrink-0" />
                In live mode these findings are emitted by the in-guest scanner that inspects real workspace files (credential regexes,
                unsafe code patterns, permissions and uid). It is a lightweight scanner, not a full SAST/CVE advisory engine. In sandbox
                mode the same structured lines are modeled by virtax/testing and labelled "modeled (sandbox)". Isolation, snapshot, destroy
                and restore steps are real Virtax SDK operations in both modes; egress enforcement is verified with an active guest probe.
              </p>
            </div>
          </Panel>
        </div>
      </div>

      {/* Policies */}
      <section>
        <div className="mb-3">
          <h2 className="font-display text-[17px] font-semibold tracking-tight text-white">Security policies</h2>
          <p className="mt-0.5 text-xs text-forge-muted">
            Every workload network is created with the egress rules of its policy, then read back from Virtax and compared field by
            field. Isolation is always on; policies differ in egress, snapshotting and rollback.
          </p>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          {policies.map((policy) => {
            const tone = POLICY_TONE[policy.id];
            return (
              <Panel key={policy.id} className="flex flex-col">
                <div className="flex items-start justify-between gap-3 px-4 pb-2.5 pt-4">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <span className={cn("inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border", tone.border, tone.bg, tone.text)}>
                      {policy.id === "strict" ? <Lock size={16} /> : policy.id === "open" ? <Globe size={16} /> : <ShieldCheck size={16} />}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display text-[14px] font-semibold tracking-tight text-white">{policy.name}</h3>
                        <span className="font-mono text-[10px] uppercase tracking-wider text-forge-faint">{policy.id}</span>
                      </div>
                      <p className="mt-0.5 text-[11.5px] leading-relaxed text-forge-muted">{policy.description}</p>
                    </div>
                  </div>
                </div>
                <div className="mx-4 mb-3 flex flex-wrap gap-1.5">
                  <Pill className={cn("border", tone.border, tone.bg, tone.text)} dot={tone.dot}>
                    {EGRESS_MODE_LABEL[policy.egressMode]}
                  </Pill>
                  {policy.snapshotBeforeRun && (
                    <Pill className="border-sky-400/25 bg-sky-400/10 text-sky-200">
                      <Camera size={10} /> pre-run snapshot
                    </Pill>
                  )}
                  {policy.rollbackAfterRun && (
                    <Pill className="border-emerald-400/25 bg-emerald-400/10 text-emerald-200">
                      <Undo2 size={10} /> destroy + restore
                    </Pill>
                  )}
                  <Pill className="border-white/10 bg-white/[0.04] text-slate-300">
                    <Network size={10} /> dedicated network
                  </Pill>
                  <Pill className="border-white/10 bg-white/[0.04] text-slate-300">default: {policyDefaultsFor(policy)}</Pill>
                </div>
                <div className="mx-4 mb-4 rounded-xl border border-white/[0.06] bg-black/25 px-3 py-2.5">
                  <div className="mb-1.5 text-[9.5px] font-semibold uppercase tracking-[0.09em] text-forge-faint">net0 egress rules</div>
                  {policy.rules.length === 0 ? (
                    <div className="font-mono text-[11.5px] text-forge-muted">no rules · unrestricted outbound networking</div>
                  ) : (
                    <div className="space-y-1">
                      {policy.rules.map((rule, index) => (
                        <div key={index} className="flex items-center gap-2 font-mono text-[11px]">
                          <span
                            className={cn(
                              "inline-block w-10 shrink-0 rounded px-1 py-0.5 text-center text-[9.5px] font-semibold uppercase",
                              rule.action === "allow" ? "bg-emerald-400/10 text-emerald-300" : "bg-rose-400/10 text-rose-300",
                            )}
                          >
                            {rule.action}
                          </span>
                          <span className="text-slate-300">{describeEgressRule(rule)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </Panel>
            );
          })}
        </div>
      </section>

      {/* Evidence table */}
      <Panel>
        <PanelHeader
          icon={CircleCheckBig}
          title="Isolation & egress evidence"
          subtitle="Read-back proofs recorded per workload from the Virtax API. Click a row to inspect the full security report."
          action={
            <span className="hidden items-center gap-1.5 text-[11px] text-forge-faint sm:inline-flex">
              <Server size={12} /> {readbackOk}/{readbackTotal || 0} checks passed
            </span>
          }
        />
        <div className="px-5 pb-3">
          <ProgressBar value={readbackTotal ? (readbackOk / readbackTotal) * 100 : 0} tone="emerald" />
        </div>
        <div className="overflow-x-auto">
          {evidence.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-forge-muted">No provisioned workloads yet.</div>
          ) : (
            <table className="table-base">
              <thead>
                <tr>
                  <th>Workload</th>
                  <th>Policy</th>
                  <th>Isolation</th>
                  <th>Egress</th>
                  <th>Pre-snapshot</th>
                  <th>Rollback</th>
                  <th>Status</th>
                  <th className="text-right">Age</th>
                </tr>
              </thead>
              <tbody>
                {evidence.map((workload) => {
                  const security = workload.security;
                  if (!security) return null;
                  const iso = checkByName(workload, "dedicated");
                  const egress = checkByName(workload, "egress");
                  const meta = ENGINE_META[workload.engine];
                  return (
                    <tr key={workload.id} className="click-row" onClick={() => openWorkload(workload.id)}>
                      <td>
                        <div className="flex items-center gap-2.5">
                          <EngineIcon engine={workload.engine} size="sm" />
                          <div className="min-w-0">
                            <div className="truncate text-[12.5px] font-medium text-slate-100">{workload.name}</div>
                            <div className="font-mono text-[10.5px] text-forge-faint">
                              <span className={meta.text}>{meta.label}</span> · {workload.id}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <PolicyChip policyId={workload.policyId} label={workload.policyName.split(" ")[0]} />
                      </td>
                      <td>
                        <EvidenceCell passed={iso?.passed} label={iso?.passed ? "1 member" : iso ? "failed" : "pending"} />
                      </td>
                      <td>
                        <EvidenceCell
                          passed={egress?.passed}
                          label={
                            egress?.passed
                              ? security.egressMode === "deny-all"
                                ? "deny-all ✓"
                                : `${security.egressRules} rules ✓`
                              : egress
                                ? "mismatch"
                                : "pending"
                          }
                        />
                      </td>
                      <td>
                        {security.preSnapshotId ? (
                          <span className="font-mono text-[11px] text-sky-200">{security.preSnapshotId}</span>
                        ) : (
                          <span className="text-[11px] text-forge-faint">—</span>
                        )}
                      </td>
                      <td>
                        {security.rolledBack ? (
                          <Pill className="border-emerald-400/25 bg-emerald-400/10 text-emerald-200">
                            <Undo2 size={10} /> verified
                          </Pill>
                        ) : workload.policyId === "strict" && !["completed", "failed"].includes(workload.status) ? (
                          <span className="text-[11px] text-amber-200/80">in progress</span>
                        ) : (
                          <span className="text-[11px] text-forge-faint">not required</span>
                        )}
                      </td>
                      <td>
                        <StatusPill status={workload.status} />
                      </td>
                      <td className="whitespace-nowrap text-right text-[11px] text-forge-faint" title={fmtDateTime(workload.createdAt)}>
                        {timeAgo(workload.createdAt, now)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </Panel>

      {/* Honest boundary */}
      <Panel className="px-5 py-4">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-amber-400/20 bg-amber-400/[0.07] text-amber-200">
            <Sparkles size={15} />
          </span>
          <div className="min-w-0">
            <h3 className="font-display text-[14px] font-semibold tracking-tight text-white">What VMShield proves — and what it doesn't</h3>
            <div className="mt-2 grid gap-3 text-[11.5px] leading-relaxed text-forge-muted md:grid-cols-2">
              <div>
                <div className="mb-1 flex items-center gap-1.5 font-medium text-emerald-200">
                  <CheckMark passed size={12} /> Verified against the Virtax API
                </div>
                <ul className="list-disc space-y-1 pl-4">
                  <li>Every VM sits on a freshly created network whose member list is read back and must contain exactly that one microVM.</li>
                  <li>net0 egress rules are read back from Virtax and compared with the policy — strict means a single deny 0.0.0.0/0 rule.</li>
                  <li>A snapshot point is captured with wait:true before untrusted code executes, then the original VM and boot disk are removed.</li>
                  <li>A new microVM is created from that point and a boot verification command must exit 0.</li>
                  <li>Rolled-back and restored resources are destroyed afterwards, with list() reads confirming absence.</li>
                </ul>
              </div>
              <div>
                <div className="mb-1 flex items-center gap-1.5 font-medium text-amber-200">
                  <Info size={12} /> Modeled, simulated or not claimed
                </div>
                <ul className="list-disc space-y-1 pl-4">
                  <li>Live-mode findings come from a lightweight in-guest file scanner (secrets patterns, unsafe code patterns, permissions, uid) plus an offline manifest inventory — not a full SAST/CVE advisory engine.</li>
                  <li>In sandbox mode, guest commands and scan findings are modeled by the official virtax/testing fake shell — nothing is really downloaded, compiled or scanned.</li>
                  <li>Per-workload CPU and memory charts are modeled from allocations; no guest metrics agent is installed.</li>
                  <li>NexusForge does not claim microVM live migration or instant memory cloning; clones boot from snapshot points.</li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      </Panel>

      <div className="flex items-center justify-between gap-3 text-[11px] text-forge-faint">
        <span className="inline-flex items-center gap-1.5">
          <Clock size={12} /> Security evidence updates live as workloads progress.
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Globe size={12} /> Policy enforcement is set on creation — it cannot be relaxed after a workload boots.
        </span>
      </div>
    </div>
  );
}

function EvidenceCell({ passed, label }: { passed?: boolean; label: string }) {
  if (passed === undefined) {
    return <span className="text-[11px] text-forge-faint">pending</span>;
  }
  return (
    <span className={cn("inline-flex items-center gap-1 text-[11.5px] font-medium", passed ? "text-emerald-200" : "text-rose-200")}>
      <CheckMark passed={passed} size={12} />
      {label}
    </span>
  );
}
