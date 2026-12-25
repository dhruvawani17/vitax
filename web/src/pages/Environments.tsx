import { useState } from "react";
import {
  ArrowRightLeft,
  Camera,
  Clock,
  Copy,
  HardDrive,
  Info,
  Layers,
  Moon,
  Pause,
  Play,
  Plus,
  Power,
  Snowflake,
  Sparkles,
  Trash2,
  Zap,
} from "lucide-react";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  EngineIcon,
  Modal,
  Panel,
  PanelHeader,
  PhasePill,
  Pill,
  PolicyChip,
  Spinner,
} from "../components/ui";
import { api } from "../lib/api";
import { cn, errorMessage, fmtDateTime, fmtMbAsGb, timeAgo } from "../lib/format";
import { ENGINES, ENGINE_META, POLICY_TONE } from "../lib/theme";
import type { Engine, Environment, PolicyId, Template } from "../lib/types";
import { useApp, useNow } from "../state/store";

type EnvAction = "start" | "stop" | "pause" | "resume" | "hibernate" | "wake" | "migrate";

const ACTION_META: Record<EnvAction, { label: string; icon: typeof Play }> = {
  start: { label: "Start", icon: Play },
  stop: { label: "Stop", icon: Power },
  pause: { label: "Pause", icon: Pause },
  resume: { label: "Resume", icon: Play },
  hibernate: { label: "Hibernate", icon: Snowflake },
  wake: { label: "Wake", icon: Zap },
  migrate: { label: "Migrate", icon: ArrowRightLeft },
};

function envActions(phase: Environment["phase"]): EnvAction[] {
  switch (phase) {
    case "running":
      return ["pause", "hibernate", "migrate", "stop"];
    case "paused":
      return ["resume", "hibernate", "stop"];
    case "hibernated":
      return ["wake"];
    case "stopped":
      return ["start"];
    default:
      return [];
  }
}

const DEFAULT_POLICY: Record<Engine, PolicyId> = {
  agentforge: "registry",
  flashci: "ci",
  vmshield: "strict",
  general: "open",
};

function CreateEnvironmentModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (env: Environment) => void;
}) {
  const { state, toast } = useApp();
  const policies = state?.policies ?? [];
  const [name, setName] = useState("");
  const [engine, setEngine] = useState<Engine>("general");
  const [policyId, setPolicyId] = useState<PolicyId>("registry");
  const [cpus, setCpus] = useState(1);
  const [memoryMb, setMemoryMb] = useState(1024);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setName("");
    setEngine("general");
    setPolicyId("registry");
    setCpus(1);
    setMemoryMb(1024);
  };

  const chooseEngine = (next: Engine) => {
    setEngine(next);
    setPolicyId(DEFAULT_POLICY[next]);
  };

  const submit = async () => {
    setBusy(true);
    try {
      const { environment } = await api.createEnvironment({
        name: name.trim() || undefined,
        engine,
        policyId,
        cpus: Math.max(1, Math.min(8, Math.round(Number(cpus) || 1))),
        memoryMb: Math.max(256, Math.min(16384, Math.round(Number(memoryMb) || 1024))),
      });
      toast(`${environment.name} is ${environment.phase} on ${environment.worker ?? "a worker"}`, "success");
      reset();
      onCreated(environment);
      onClose();
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title="New persistent environment"
      subtitle="A long-lived microVM cloned from the golden snapshot. Start, stop, pause, hibernate, snapshot and clone it — or terminate it when done."
      icon={
        <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-violet-400/25 bg-violet-400/10 text-violet-300">
          <Layers size={19} />
        </span>
      }
      size="md"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" onClick={() => void submit()} disabled={busy}>
            {busy ? <Spinner className="h-3.5 w-3.5" /> : <Plus size={14} />}
            {busy ? "Provisioning…" : "Create environment"}
          </Button>
        </>
      }
    >
      <div className="space-y-3.5">
        <div>
          <label className="label" htmlFor="env-name">
            Name
          </label>
          <input
            id="env-name"
            className="input"
            placeholder="e.g. qa-sandbox"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div>
          <span className="label">Engine profile</span>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {ENGINES.map((entry) => {
              const meta = ENGINE_META[entry];
              const selected = engine === entry;
              return (
                <button
                  key={entry}
                  type="button"
                  onClick={() => chooseEngine(entry)}
                  className={cn(
                    "flex items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition",
                    selected
                      ? cn(meta.border, meta.bg)
                      : "border-white/[0.07] bg-white/[0.02] hover:border-white/20",
                  )}
                >
                  <EngineIcon engine={entry} size="sm" />
                  <span className={cn("truncate text-[12px] font-medium", selected ? "text-white" : "text-slate-300")}>
                    {meta.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="env-cpus">
              vCPU
            </label>
            <input
              id="env-cpus"
              type="number"
              min={1}
              max={8}
              className="input font-mono"
              value={cpus}
              onChange={(event) => setCpus(Number(event.target.value))}
            />
          </div>
          <div>
            <label className="label" htmlFor="env-mem">
              Memory (MiB)
            </label>
            <input
              id="env-mem"
              type="number"
              min={256}
              max={16384}
              step={256}
              className="input font-mono"
              value={memoryMb}
              onChange={(event) => setMemoryMb(Number(event.target.value))}
            />
          </div>
        </div>
        <div>
          <label className="label" htmlFor="env-policy">
            Network policy
          </label>
          <select
            id="env-policy"
            className="select"
            value={policyId}
            onChange={(event) => setPolicyId(event.target.value as PolicyId)}
          >
            {policies.map((policy) => (
              <option key={policy.id} value={policy.id}>
                {policy.name} — {policy.short}
              </option>
            ))}
          </select>
          <p className="mt-1.5 text-[11.5px] leading-relaxed text-forge-muted">
            {policies.find((policy) => policy.id === policyId)?.description}
          </p>
        </div>
        <div className="flex items-start gap-2 rounded-lg border border-white/[0.07] bg-black/20 px-3 py-2.5 text-[11.5px] leading-relaxed text-forge-muted">
          <Info size={13} className="mt-0.5 shrink-0 text-forge-faint" />
          Persistent environments keep their microVM, boot disk and dedicated network until you terminate them. Snapshots you capture
          become cloneable templates.
        </div>
      </div>
    </Modal>
  );
}

function CloneTemplateModal({
  template,
  onClose,
}: {
  template: Template | null;
  onClose: () => void;
}) {
  const { state, toast } = useApp();
  const policies = state?.policies ?? [];
  const [name, setName] = useState("");
  const [cpus, setCpus] = useState(1);
  const [memoryMb, setMemoryMb] = useState(1024);
  const [policyId, setPolicyId] = useState<PolicyId>("registry");
  const [busy, setBusy] = useState(false);
  const [lastId, setLastId] = useState<string | null>(null);

  // Reset the form whenever a new template is selected.
  const templateKey = template?.id ?? "none";
  const [activeKey, setActiveKey] = useState(templateKey);
  if (activeKey !== templateKey) {
    setActiveKey(templateKey);
    setName(template ? `${template.name}-clone` : "");
    setCpus(template?.cpus ?? 1);
    setMemoryMb(template?.memoryMb ?? 1024);
    setPolicyId(template?.policyId ?? (template?.kind === "golden" ? "registry" : "registry"));
    setLastId(null);
  }

  if (!template) return null;

  const submit = async () => {
    setBusy(true);
    try {
      const { environment } = await api.cloneTemplate(template.id, {
        name: name.trim() || undefined,
        cpus: Math.max(1, Math.min(8, Math.round(Number(cpus) || 1))),
        memoryMb: Math.max(256, Math.min(16384, Math.round(Number(memoryMb) || 1024))),
        policyId,
      });
      toast(`Cloned ${template.name} → ${environment.name} (${environment.machineId ?? "booting"})`, "success");
      setLastId(environment.id);
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={Boolean(template)}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={`Clone ${template.name}`}
      subtitle={
        template.kind === "golden"
          ? "Boot a new persistent microVM from the pinned golden point on a worker with free capacity."
          : "Boot a new persistent microVM from this captured snapshot point. The point is copied into a fresh boot disk."
      }
      icon={
        <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-teal-400/25 bg-teal-400/10 text-teal-300">
          <Copy size={18} />
        </span>
      }
      size="md"
      footer={
        lastId ? (
          <>
            <Button variant="ghost" size="sm" onClick={onClose}>
              Close
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setLastId(null)}>
              Clone another
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" onClick={() => void submit()} disabled={busy || !template.ready}>
              {busy ? <Spinner className="h-3.5 w-3.5" /> : <Copy size={13} />}
              {busy ? "Cloning…" : "Clone into environment"}
            </Button>
          </>
        )
      }
    >
      {lastId ? (
        <div className="rounded-xl border border-emerald-400/25 bg-emerald-400/[0.07] px-4 py-3 text-[12.5px] leading-relaxed text-emerald-100">
          A fresh persistent microVM was created from <span className="font-mono text-emerald-200">{template.pointId ?? template.id}</span>.
          It is ready on the Environments list; open it to see its assigned worker, IP and dedicated network.
        </div>
      ) : (
        <div className="space-y-3.5">
          <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/[0.07] bg-black/20 px-3 py-2.5 text-[11.5px]">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-forge-faint">Point</div>
              <div className="mt-0.5 break-all font-mono text-slate-200">{template.pointId ?? "—"}</div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-forge-faint">Pinned on</div>
              <div className="mt-0.5 font-mono text-slate-200">{template.pinnedOn.join(", ") || "not pinned"}</div>
            </div>
          </div>
          <div>
            <label className="label" htmlFor="clone-name">
              Environment name
            </label>
            <input
              id="clone-name"
              className="input"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="my-clone"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="clone-cpus">
                vCPU
              </label>
              <input
                id="clone-cpus"
                type="number"
                min={1}
                max={8}
                className="input font-mono"
                value={cpus}
                onChange={(event) => setCpus(Number(event.target.value))}
              />
            </div>
            <div>
              <label className="label" htmlFor="clone-mem">
                Memory (MiB)
              </label>
              <input
                id="clone-mem"
                type="number"
                min={256}
                max={16384}
                step={256}
                className="input font-mono"
                value={memoryMb}
                onChange={(event) => setMemoryMb(Number(event.target.value))}
              />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="clone-policy">
              Network policy
            </label>
            <select
              id="clone-policy"
              className="select"
              value={policyId}
              onChange={(event) => setPolicyId(event.target.value as PolicyId)}
            >
              {policies.map((policy) => (
                <option key={policy.id} value={policy.id}>
                  {policy.name} — {policy.short}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
    </Modal>
  );
}

function EnvironmentCard({
  env,
  now,
  busyKey,
  onAction,
  onSnapshot,
  onClone,
  onTerminate,
}: {
  env: Environment;
  now: number;
  busyKey: string | null;
  onAction: (env: Environment, action: EnvAction) => void;
  onSnapshot: (env: Environment) => void;
  onClone: (env: Environment) => void;
  onTerminate: (env: Environment) => void;
}) {
  const actions = envActions(env.phase);
  const canSnapshot = env.phase === "running" || env.phase === "paused";
  const canClone = canSnapshot;
  const busy = busyKey?.startsWith(`${env.id}:`) ?? false;
  const isBusy = (key: string) => busyKey === `${env.id}:${key}`;
  return (
    <div className="panel flex flex-col overflow-hidden">
      <div className="flex items-start justify-between gap-3 px-4 pb-3 pt-4">
        <div className="flex min-w-0 items-start gap-2.5">
          <EngineIcon engine={env.engine} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="truncate font-display text-[14.5px] font-semibold tracking-tight text-white">{env.name}</h3>
              <span className="rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-forge-faint">
                {env.kind === "persistent" ? "persistent" : "workload · retained"}
              </span>
            </div>
            <div className="mt-0.5 font-mono text-[10.5px] text-forge-faint">
              {env.id} · created {timeAgo(env.createdAt, now)}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <PhasePill phase={env.phase} />
          <PolicyChip policyId={env.policyId} label={env.policyName.split(" ")[0]} />
        </div>
      </div>

      <div className="mx-4 grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2.5 text-[11.5px]">
        <div className="min-w-0">
          <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">Worker</div>
          <div className="mt-0.5 truncate font-mono text-slate-200">{env.worker ?? "—"}</div>
        </div>
        <div className="min-w-0">
          <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">IP address</div>
          <div className="mt-0.5 truncate font-mono text-slate-200">{env.ip ?? "—"}</div>
        </div>
        <div className="min-w-0">
          <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">MicroVM</div>
          <div className="mt-0.5 truncate font-mono text-slate-200">{env.machineId ?? "—"}</div>
        </div>
        <div className="min-w-0">
          <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">Network</div>
          <div className="mt-0.5 truncate font-mono text-slate-200">{env.networkId ?? "—"}</div>
        </div>
        <div className="min-w-0">
          <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">Allocation</div>
          <div className="mt-0.5 font-mono text-slate-200">
            {env.cpus} vCPU · {fmtMbAsGb(env.memoryMb)}
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">Boot disk</div>
          <div className="mt-0.5 truncate font-mono text-slate-200">{env.bootDiskId ?? "—"}</div>
        </div>
      </div>

      {env.lastAction && (
        <div className="mt-2.5 flex items-center gap-1.5 px-4 text-[10.5px] text-forge-faint">
          <Clock size={11} />
          <span className="truncate">{env.lastAction}</span>
          {env.lastActionAt && <span className="shrink-0">· {timeAgo(env.lastActionAt, now)}</span>}
        </div>
      )}
      {env.labels?.sourcePoint && (
        <div className="mt-1.5 px-4 font-mono text-[10.5px] text-teal-200/70">cloned from {env.labels.sourcePoint}</div>
      )}

      <div className="mt-auto flex flex-wrap items-center gap-1.5 border-t border-white/[0.06] bg-black/15 px-4 py-3">
        {env.phase === "provisioning" && (
          <span className="inline-flex items-center gap-1.5 text-[11.5px] text-cyan-200">
            <Spinner className="h-3.5 w-3.5" /> Booting from golden snapshot…
          </span>
        )}
        {actions.map((action) => {
          const meta = ACTION_META[action];
          const Icon = meta.icon;
          return (
            <Button
              key={action}
              variant="ghost"
              size="xs"
              disabled={busy}
              title={action === "migrate" ? "Live-migrate to the least-loaded other worker via Virtax machine.move" : undefined}
              onClick={() => onAction(env, action)}
            >
              {isBusy(action) ? <Spinner className="h-3 w-3" /> : <Icon size={11} />}
              {meta.label}
            </Button>
          );
        })}
        {canSnapshot && (
          <Button variant="ghost" size="xs" disabled={busy} onClick={() => onSnapshot(env)}>
            {isBusy("snapshot") ? <Spinner className="h-3 w-3" /> : <Camera size={11} />}
            Snapshot
          </Button>
        )}
        {canClone && (
          <Button variant="ghost" size="xs" disabled={busy} onClick={() => onClone(env)}>
            {isBusy("clone") ? <Spinner className="h-3 w-3" /> : <Copy size={11} />}
            Clone
          </Button>
        )}
        <Button
          variant="danger"
          size="xs"
          disabled={busy || env.phase === "provisioning"}
          onClick={() => onTerminate(env)}
          className="ml-auto"
        >
          {isBusy("terminate") ? <Spinner className="h-3 w-3" /> : <Trash2 size={11} />}
          Terminate
        </Button>
      </div>
    </div>
  );
}

export function Environments() {
  const { state, toast, openWorkload } = useApp();
  const now = useNow(2000);
  const [createOpen, setCreateOpen] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [terminating, setTerminating] = useState<Environment | null>(null);
  const [cloningTemplate, setCloningTemplate] = useState<Template | null>(null);
  const [deletingTemplate, setDeletingTemplate] = useState<Template | null>(null);
  const [templateBusy, setTemplateBusy] = useState<string | null>(null);
  const [templateActionBusy, setTemplateActionBusy] = useState(false);

  const environments = [...(state?.environments ?? [])].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "persistent" ? -1 : 1;
    return a.createdAt - b.createdAt;
  });
  const templates = [...(state?.templates ?? [])].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "golden" ? -1 : 1;
    return b.createdAt - a.createdAt;
  });
  const persistent = environments.filter((env) => env.kind === "persistent");
  const retained = environments.filter((env) => env.kind === "workload");
  const ready = state?.meta.status === "ready";

  const runAction = async (env: Environment, action: EnvAction) => {
    setBusyKey(`${env.id}:${action}`);
    try {
      if (action === "migrate") {
        const result = await api.migrateEnvironment(env.id);
        toast(`${env.name} live-migrated ${result.movedFrom} → ${result.movedTo} (same microVM, machine.move)`, "success");
        return;
      }
      const { environment } = await api.environmentAction(env.id, action);
      toast(`${environment.name} → ${environment.phase}`, "success");
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setBusyKey(null);
    }
  };

  const runSnapshot = async (env: Environment) => {
    setBusyKey(`${env.id}:snapshot`);
    try {
      const { template } = await api.snapshotEnvironment(env.id);
      toast(`Snapshot captured: ${template.pointId ?? template.id}`, "success");
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setBusyKey(null);
    }
  };

  const runClone = async (env: Environment) => {
    setBusyKey(`${env.id}:clone`);
    try {
      const { environment, template } = await api.cloneEnvironment(env.id);
      toast(`Cloned ${env.name} → ${environment.name} from ${template.pointId ?? template.id}`, "success");
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setBusyKey(null);
    }
  };

  const confirmTerminate = async () => {
    if (!terminating) return;
    const target = terminating;
    setBusyKey(`${target.id}:terminate`);
    setTemplateActionBusy(true);
    try {
      await api.terminateEnvironment(target.id);
      toast(`${target.name} terminated — microVM, boot disk, network and snapshots destroyed`, "success");
      setTerminating(null);
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setBusyKey(null);
      setTemplateActionBusy(false);
    }
  };

  const confirmDeleteTemplate = async () => {
    if (!deletingTemplate) return;
    const target = deletingTemplate;
    setTemplateBusy(target.id);
    setTemplateActionBusy(true);
    try {
      await api.deleteTemplate(target.id);
      toast(`Snapshot ${target.name} removed`, "success");
      setDeletingTemplate(null);
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setTemplateBusy(null);
      setTemplateActionBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-forge-muted">
          <Pill className="border-violet-400/25 bg-violet-400/10 text-violet-200" dot="bg-violet-400">
            {persistent.length} persistent
          </Pill>
          <Pill className="border-white/10 bg-white/[0.04] text-slate-300">{retained.length} retained from workloads</Pill>
          <Pill className="border-indigo-400/20 bg-indigo-400/[0.07] text-indigo-200">{templates.length} template{templates.length === 1 ? "" : "s"}</Pill>
        </div>
        <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)} disabled={!ready}>
          <Plus size={14} />
          New environment
        </Button>
      </div>

      <section>
        <div className="mb-3 flex items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-[17px] font-semibold tracking-tight text-white">Persistent environments</h2>
            <p className="mt-0.5 text-xs text-forge-muted">
              Long-lived microVMs for interactive work. Pause, hibernate, snapshot, clone or live-migrate a running microVM to another
              worker with Virtax <span className="font-mono text-forge-faint">machine.move</span> — same machine, disks and network.
              Disposable per-workload environments are destroyed automatically and appear here only when auto-cleanup was disabled.
            </p>
          </div>
        </div>

        {environments.length === 0 ? (
          <Panel>
            <EmptyState
              icon={Layers}
              title="No environments yet"
              body="Create a persistent environment from the golden snapshot, or clone a captured template. You can pause, hibernate and snapshot it while keeping the same microVM."
              action={
                <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)} disabled={!ready}>
                  <Plus size={14} />
                  New environment
                </Button>
              }
            />
          </Panel>
        ) : (
          <div className="grid gap-4 xl:grid-cols-2">
            {environments.map((env) => (
              <EnvironmentCard
                key={env.id}
                env={env}
                now={now}
                busyKey={busyKey}
                onAction={(target, action) => void runAction(target, action)}
                onSnapshot={(target) => void runSnapshot(target)}
                onClone={(target) => void runClone(target)}
                onTerminate={(target) => setTerminating(target)}
              />
            ))}
          </div>
        )}

        {retained.length > 0 && (
          <p className="mt-2.5 flex items-center gap-1.5 text-[11px] text-amber-200/70">
            <Info size={12} />
            Retained workload environments exist because auto-cleanup was off when they finished. Terminate them here to free capacity.
          </p>
        )}
      </section>

      <section>
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-[17px] font-semibold tracking-tight text-white">Golden snapshot &amp; templates</h2>
            <p className="mt-0.5 text-xs text-forge-muted">
              Every workload and new environment cold-starts from the pinned golden point. Snapshots captured from environments become
              reusable clone sources.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-forge-faint">
            <Info size={12} /> points are pinned across workers via the Virtax point API when supported
          </span>
        </div>

        <Panel className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Template</th>
                  <th>Kind</th>
                  <th>Image / note</th>
                  <th>Point</th>
                  <th>Pinning</th>
                  <th>Created</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {templates.map((template) => {
                  const policyTone = template.policyId ? POLICY_TONE[template.policyId] : null;
                  const busy = templateBusy === template.id;
                  return (
                    <tr key={template.id}>
                      <td>
                        <div className="flex items-center gap-2.5">
                          <span
                            className={cn(
                              "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border",
                              template.kind === "golden"
                                ? "border-amber-400/25 bg-amber-400/10 text-amber-300"
                                : "border-indigo-400/25 bg-indigo-400/10 text-indigo-300",
                            )}
                          >
                            {template.kind === "golden" ? <Sparkles size={15} /> : <Camera size={15} />}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-[12.5px] font-medium text-slate-100">{template.name}</div>
                            <div className="font-mono text-[10.5px] text-forge-faint">
                              {template.kind === "golden" ? "required for provisioning" : `from ${template.sourceMachineId ?? "environment"}`}
                              {template.cpus ? ` · ${template.cpus} vCPU / ${fmtMbAsGb(template.memoryMb ?? 0)}` : ""}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <Pill
                          className={cn(
                            "border",
                            template.kind === "golden"
                              ? "border-amber-400/25 bg-amber-400/10 text-amber-200"
                              : "border-indigo-400/25 bg-indigo-400/10 text-indigo-200",
                          )}
                        >
                          {template.kind === "golden" ? "golden base" : "snapshot"}
                        </Pill>
                        {policyTone && template.policyId && (
                          <span className="ml-1.5">
                            <PolicyChip policyId={template.policyId} label={template.policyId} />
                          </span>
                        )}
                      </td>
                      <td className="max-w-[260px]">
                        <div className="truncate font-mono text-[11px] text-slate-300">{template.image}</div>
                        {template.note && <div className="mt-0.5 line-clamp-2 text-[10.5px] text-forge-faint">{template.note}</div>}
                      </td>
                      <td className="font-mono text-[11px] text-slate-300">{template.pointId ?? "—"}</td>
                      <td>
                        {template.pinned ? (
                          <div>
                            <Pill className="border-emerald-400/25 bg-emerald-400/10 text-emerald-200" dot="bg-emerald-400">
                              pinned · {template.pinnedOn.length} worker{template.pinnedOn.length === 1 ? "" : "s"}
                            </Pill>
                            <div className="mt-1 font-mono text-[10px] text-forge-faint">{template.pinnedOn.join(", ")}</div>
                          </div>
                        ) : (
                          <Pill className="border-white/10 bg-white/[0.04] text-slate-400">not pinned</Pill>
                        )}
                      </td>
                      <td className="whitespace-nowrap text-[11.5px] text-forge-muted">{fmtDateTime(template.createdAt)}</td>
                      <td>
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => setCloningTemplate(template)}
                            disabled={!ready || !template.ready || !template.pointId}
                          >
                            <Copy size={11} />
                            Clone
                          </Button>
                          {template.kind !== "golden" && (
                            <Button
                              variant="danger"
                              size="xs"
                              onClick={() => setDeletingTemplate(template)}
                              disabled={busy || !ready}
                            >
                              {busy ? <Spinner className="h-3 w-3" /> : <Trash2 size={11} />}
                              Delete
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      </section>

      <Panel className="px-4 py-3.5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5">
            <HardDrive size={15} className="mt-0.5 shrink-0 text-forge-faint" />
            <p className="text-[11.5px] leading-relaxed text-forge-muted">
              <span className="font-medium text-slate-200">How cloning works:</span> a persistent environment is a fresh microVM whose
              boot disk is created from a Virtax point resumed via <span className="mono">client.image.point(point)</span>, attached
              to its own dedicated network with the selected egress policy. Snapshots stay as templates until you delete them.
            </p>
          </div>
        </div>
      </Panel>

      <CreateEnvironmentModal open={createOpen} onClose={() => setCreateOpen(false)} onCreated={() => undefined} />
      <CloneTemplateModal template={cloningTemplate} onClose={() => setCloningTemplate(null)} />

      <ConfirmDialog
        open={Boolean(terminating)}
        title="Terminate environment?"
        confirmLabel="Terminate & destroy"
        danger
        busy={templateActionBusy}
        onCancel={() => setTerminating(null)}
        onConfirm={() => void confirmTerminate()}
        body={
          terminating && (
            <div className="space-y-2">
              <p>
                This destroys <strong className="font-semibold text-white">{terminating.name}</strong> (
                <span className="font-mono text-xs">{terminating.machineId}</span>), its boot disk, its dedicated network and any
                snapshot points captured from it. The action is verified against the Virtax API and cannot be undone.
              </p>
              {terminating.kind === "workload" && terminating.workloadId && (
                <button
                  type="button"
                  className="link inline-flex items-center gap-1 text-xs"
                  onClick={() => {
                    const id = terminating.workloadId;
                    setTerminating(null);
                    if (id) openWorkload(id);
                  }}
                >
                  <Moon size={12} /> Open originating workload
                </button>
              )}
            </div>
          )
        }
      />

      <ConfirmDialog
        open={Boolean(deletingTemplate)}
        title="Delete snapshot template?"
        confirmLabel="Delete snapshot"
        danger
        busy={templateActionBusy}
        onCancel={() => setDeletingTemplate(null)}
        onConfirm={() => void confirmDeleteTemplate()}
        body={
          deletingTemplate && (
            <p>
              This removes template <strong className="font-semibold text-white">{deletingTemplate.name}</strong> and its snapshot point{" "}
              <span className="font-mono text-xs">{deletingTemplate.pointId}</span> from Virtax. Existing environments cloned from it
              keep running.
            </p>
          )
        }
      />
    </div>
  );
}
