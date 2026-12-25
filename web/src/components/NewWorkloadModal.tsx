import { useEffect, useState } from "react";
import { GitBranch, Info, Lock, Sparkles, Zap } from "lucide-react";
import { api } from "../lib/api";
import { cn, errorMessage } from "../lib/format";
import { ENGINE_META, ENGINES } from "../lib/theme";
import type { Engine, PolicyId } from "../lib/types";
import { useApp } from "../state/store";
import { Button, EngineIcon, Modal, Spinner } from "./ui";

interface FormState {
  engine: Engine;
  name: string;
  task: string;
  repo: string;
  branch: string;
  scanType: string;
  command: string;
  cpus: number;
  memoryMb: number;
  policyId: PolicyId;
  failOnce: boolean;
}

const ENGINE_FORM_DEFAULTS: Record<Engine, { cpus: number; memoryMb: number; policyId: PolicyId }> = {
  agentforge: { cpus: 2, memoryMb: 2048, policyId: "registry" },
  flashci: { cpus: 2, memoryMb: 2048, policyId: "ci" },
  vmshield: { cpus: 1, memoryMb: 1024, policyId: "strict" },
  general: { cpus: 1, memoryMb: 1024, policyId: "open" },
};

const SCAN_TYPES = [
  { value: "untrusted-pr", label: "Untrusted PR review" },
  { value: "dependency-audit", label: "Dependency audit" },
  { value: "secret-scan", label: "Secret scan" },
  { value: "container-image", label: "Container image scan" },
  { value: "iac-plan", label: "IaC plan review" },
];

function freshForm(engine: Engine): FormState {
  return {
    engine,
    name: "",
    task: "",
    repo: "github.com/acme/storefront-api",
    branch: "main",
    scanType: "untrusted-pr",
    command: "",
    ...ENGINE_FORM_DEFAULTS[engine],
    failOnce: false,
  };
}

export function NewWorkloadModal() {
  const { state, newWorkloadOpen, newWorkloadEngine, closeNewWorkload, toast } = useApp();
  const [form, setForm] = useState<FormState>(() => freshForm("agentforge"));
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (newWorkloadOpen) {
      setForm(freshForm(newWorkloadEngine ?? "agentforge"));
      setSubmitting(false);
    }
  }, [newWorkloadOpen, newWorkloadEngine]);

  const meta = ENGINE_META[form.engine];
  const policies = state?.policies ?? [];
  const ready = state?.meta.status === "ready";
  const selectedPolicy = policies.find((p) => p.id === form.policyId);

  const patch = (next: Partial<FormState>) => setForm((current) => ({ ...current, ...next }));

  const chooseEngine = (engine: Engine) => {
    setForm((current) => ({ ...current, engine, ...ENGINE_FORM_DEFAULTS[engine] }));
  };

  const submit = async () => {
    if (!ready) return;
    if ((form.engine === "flashci" || form.engine === "vmshield") && !form.repo.trim()) {
      toast("Repository is required for this engine", "error");
      return;
    }
    const cpus = Math.max(1, Math.min(16, Math.round(Number(form.cpus) || ENGINE_FORM_DEFAULTS[form.engine].cpus)));
    const memoryMb = Math.max(256, Math.min(32768, Math.round(Number(form.memoryMb) || ENGINE_FORM_DEFAULTS[form.engine].memoryMb)));
    const payload: Record<string, unknown> = {
      engine: form.engine,
      cpus,
      memoryMb,
      policyId: form.engine === "vmshield" ? "strict" : form.policyId,
      failOnce: form.failOnce,
    };
    if (form.name.trim()) payload.name = form.name.trim();
    if (form.engine === "agentforge") payload.task = form.task.trim() || undefined;
    if (form.engine === "flashci") {
      payload.repo = form.repo.trim();
      payload.branch = form.branch.trim() || "main";
    }
    if (form.engine === "vmshield") {
      payload.scanType = form.scanType;
      payload.repo = form.repo.trim();
    }
    if (form.engine === "general") payload.command = form.command.trim() || undefined;

    setSubmitting(true);
    try {
      const { workload } = await api.createWorkload(payload);
      toast(`Queued ${workload.name} · booting a disposable microVM`, "success");
      closeNewWorkload();
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setSubmitting(false);
    }
  };

  const steps =
    form.engine === "vmshield"
      ? ["Golden snapshot", "Dedicated network", "Snapshot + rollback", "Scan (3 steps)", "Destroy & verify"]
      : ["Golden snapshot", "Dedicated network", "Isolation + egress verified", "Execute (3 steps)", "Destroy & verify"];

  return (
    <Modal
      open={newWorkloadOpen}
      onClose={closeNewWorkload}
      size="lg"
      icon={<EngineIcon engine={form.engine} size="lg" />}
      title="Submit a workload"
      subtitle="Three commands, one disposable microVM. NexusForge provisions it, proves its isolation, watches it, and destroys it."
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={closeNewWorkload} disabled={submitting}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" onClick={() => void submit()} disabled={submitting || !ready}>
            {submitting ? <Spinner className="h-3.5 w-3.5" /> : <Zap size={14} />}
            {submitting ? "Provisioning…" : "Provision & run"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <span className="label">Engine</span>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {ENGINES.map((engine) => {
              const engineMeta = ENGINE_META[engine];
              const selected = form.engine === engine;
              return (
                <button
                  key={engine}
                  type="button"
                  onClick={() => chooseEngine(engine)}
                  className={cn(
                    "flex items-center gap-2.5 rounded-xl border px-2.5 py-2.5 text-left transition",
                    selected
                      ? cn(engineMeta.border, engineMeta.bg)
                      : "border-white/[0.07] bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.04]",
                  )}
                >
                  <EngineIcon engine={engine} size="sm" />
                  <span className="min-w-0">
                    <span className={cn("block truncate text-[12.5px] font-semibold", selected ? "text-white" : "text-slate-200")}>
                      {engineMeta.label}
                    </span>
                    <span className="block truncate text-[10.5px] text-forge-faint">{engineMeta.tagline}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="panel-flat space-y-3 p-3.5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="label" htmlFor="nf-name">
                Name <span className="normal-case tracking-normal text-forge-faint/80">(optional)</span>
              </label>
              <input
                id="nf-name"
                className="input"
                placeholder={`e.g. ${form.engine === "agentforge" ? "agent-refactor-ledger" : form.engine === "flashci" ? "ci-checkout-service" : form.engine === "vmshield" ? "shield-untrusted-pr" : "nightly-report"}`}
                value={form.name}
                onChange={(event) => patch({ name: event.target.value })}
              />
            </div>

            {form.engine === "agentforge" && (
              <div className="sm:col-span-2">
                <label className="label" htmlFor="nf-task">
                  Agent task
                </label>
                <textarea
                  id="nf-task"
                  className="textarea"
                  placeholder="Refactor the checkout service and add idempotent retry handling"
                  value={form.task}
                  onChange={(event) => patch({ task: event.target.value })}
                />
              </div>
            )}

            {form.engine === "flashci" && (
              <>
                <div>
                  <label className="label" htmlFor="nf-repo">
                    Repository
                  </label>
                  <input
                    id="nf-repo"
                    className="input font-mono text-xs"
                    value={form.repo}
                    onChange={(event) => patch({ repo: event.target.value })}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="nf-branch">
                    Branch / ref
                  </label>
                  <input
                    id="nf-branch"
                    className="input font-mono text-xs"
                    value={form.branch}
                    onChange={(event) => patch({ branch: event.target.value })}
                  />
                </div>
              </>
            )}

            {form.engine === "vmshield" && (
              <>
                <div>
                  <label className="label" htmlFor="nf-scan">
                    Scan profile
                  </label>
                  <select
                    id="nf-scan"
                    className="select"
                    value={form.scanType}
                    onChange={(event) => patch({ scanType: event.target.value })}
                  >
                    {SCAN_TYPES.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label" htmlFor="nf-scan-repo">
                    Repository / artifact
                  </label>
                  <input
                    id="nf-scan-repo"
                    className="input font-mono text-xs"
                    value={form.repo}
                    onChange={(event) => patch({ repo: event.target.value })}
                  />
                </div>
                <div className="sm:col-span-2 flex items-start gap-2 rounded-lg border border-emerald-400/20 bg-emerald-400/[0.06] px-3 py-2 text-[11.5px] leading-relaxed text-emerald-100/85">
                  <Lock size={13} className="mt-0.5 shrink-0 text-emerald-300" />
                  <span>
                    VMShield always runs under the <strong className="font-semibold text-emerald-200">Strict</strong> policy: egress
                    denied, a pre-execution snapshot is captured before untrusted code runs, and the original microVM is destroyed
                    and restored from that snapshot afterwards.
                  </span>
                </div>
              </>
            )}

            {form.engine === "general" && (
              <div className="sm:col-span-2">
                <label className="label" htmlFor="nf-command">
                  Shell command
                </label>
                <textarea
                  id="nf-command"
                  className="textarea font-mono text-xs"
                  placeholder={'echo "hello from a disposable microVM" && uname -sm'}
                  value={form.command}
                  onChange={(event) => patch({ command: event.target.value })}
                />
              </div>
            )}

            <div>
              <label className="label" htmlFor="nf-cpus">
                vCPU
              </label>
              <input
                id="nf-cpus"
                type="number"
                min={1}
                max={16}
                step={1}
                className="input font-mono"
                value={form.cpus}
                onChange={(event) => patch({ cpus: Number(event.target.value) })}
              />
            </div>
            <div>
              <label className="label" htmlFor="nf-mem">
                Memory (MiB)
              </label>
              <input
                id="nf-mem"
                type="number"
                min={256}
                max={32768}
                step={256}
                className="input font-mono"
                value={form.memoryMb}
                onChange={(event) => patch({ memoryMb: Number(event.target.value) })}
              />
            </div>

            <div className="sm:col-span-2">
              <label className="label" htmlFor="nf-policy">
                Security policy
              </label>
              <select
                id="nf-policy"
                className="select"
                value={form.engine === "vmshield" ? "strict" : form.policyId}
                disabled={form.engine === "vmshield"}
                onChange={(event) => patch({ policyId: event.target.value as PolicyId })}
              >
                {policies.map((policy) => (
                  <option key={policy.id} value={policy.id}>
                    {policy.name} — {policy.short}
                  </option>
                ))}
              </select>
              {selectedPolicy && (
                <p className="mt-1.5 flex items-start gap-1.5 text-[11.5px] leading-relaxed text-forge-muted">
                  <Info size={12} className="mt-0.5 shrink-0 text-forge-faint" />
                  {selectedPolicy.description}
                </p>
              )}
            </div>
          </div>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-white/[0.06] bg-black/20 px-3 py-2.5">
            <input
              type="checkbox"
              className="mt-0.5 h-3.5 w-3.5 accent-teal-400"
              checked={form.failOnce}
              onChange={(event) => patch({ failOnce: event.target.checked })}
            />
            <span className="text-[12px] leading-snug">
              <span className="font-medium text-slate-200">Inject one deliberate failure</span>
              <span className="block text-[11px] text-forge-muted">
                The middle step exits 1 once. If auto-recovery is enabled, NexusForge destroys the failed microVM, boots a fresh one
                from the golden snapshot, and reruns the plan.
              </span>
            </span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[11px] text-forge-muted">
          <span className="inline-flex items-center gap-1 font-medium text-forge-faint">
            <Sparkles size={12} /> Pipeline
          </span>
          {steps.map((step, index) => (
            <span key={step} className="inline-flex items-center gap-2">
              {index > 0 && <span className="text-forge-faint/60">→</span>}
              <span className={cn(index === 0 && "text-slate-300")}>{step}</span>
            </span>
          ))}
        </div>

        {form.engine === "agentforge" && (
          <div className="flex items-center gap-2 text-[11px] text-forge-faint">
            <GitBranch size={12} />
            <span>
              AgentForge runs a three-step agent loop: workspace bootstrap, solution generation with self-tests, then packaging the
              result artifact at /workspace/result.json.
            </span>
          </div>
        )}

      </div>
    </Modal>
  );
}
