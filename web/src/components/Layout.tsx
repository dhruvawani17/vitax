import { useId, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  Activity,
  ArrowUpRight,
  Boxes,
  CircleCheckBig,
  CircleX,
  Gauge,
  Github,
  Info,
  Layers,
  LayoutDashboard,
  LoaderCircle,
  Plus,
  ShieldCheck,
  Workflow,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { cn, errorMessage } from "../lib/format";
import { ACTIVE_STATUSES } from "../lib/theme";
import { useApp, type ToastTone } from "../state/store";
import { NewWorkloadModal } from "./NewWorkloadModal";
import { WorkloadDrawer } from "./WorkloadDrawer";
import { Button, Spinner } from "./ui";

export function BrandMark({ className }: { className?: string }) {
  const gradientId = `nf-brand-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <span
      className={cn(
        "relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/20 bg-gradient-to-br from-[#ffb454] via-[#ff7a45] to-[#8a5cff] shadow-[0_8px_24px_-6px_rgba(255,140,70,0.7),inset_0_1px_0_rgba(255,255,255,0.35)]",
        className,
      )}
    >
      <svg viewBox="0 0 64 64" className="h-[58%] w-[58%]" aria-hidden="true">
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#fffaf3" />
            <stop offset="1" stopColor="#ffe2c4" />
          </linearGradient>
        </defs>
        <path
          d="M32 7 52 18.8v22.4L32 53 12 41.2V18.8z"
          fill="none"
          stroke={`url(#${gradientId})`}
          strokeWidth="4"
          strokeLinejoin="round"
        />
        <path d="M35.5 16 21.5 35.5h9.6L27 48.5 42.5 28h-9.8z" fill={`url(#${gradientId})`} />
      </svg>
    </span>
  );
}

interface NavItem {
  to: string;
  label: string;
  short: string;
  icon: LucideIcon;
}

const NAV_ITEMS: NavItem[] = [
  { to: "/", label: "Overview", short: "Home", icon: LayoutDashboard },
  { to: "/workloads", label: "Workloads", short: "Jobs", icon: Boxes },
  { to: "/environments", label: "Environments", short: "VMs", icon: Layers },
  { to: "/stress-test", label: "Stress Test", short: "Proof", icon: Gauge },
  { to: "/security", label: "Security", short: "Shield", icon: ShieldCheck },
  { to: "/observability", label: "Observability", short: "Metrics", icon: Activity },
  { to: "/automation", label: "Automation", short: "Auto", icon: Workflow },
];

const PAGE_META: Record<string, { eyebrow: string; title: string; subtitle: string }> = {
  "/": { eyebrow: "Command center", title: "Overview", subtitle: "Command center for disposable microVM execution" },
  "/workloads": { eyebrow: "Execution", title: "Workloads", subtitle: "Submit, watch and audit every execution" },
  "/environments": { eyebrow: "Persistent compute", title: "Environments", subtitle: "Persistent microVMs, snapshots, clones and live migration" },
  "/stress-test": { eyebrow: "Signature proof", title: "Stress Test", subtitle: "The 20-workload proof across four engines" },
  "/security": { eyebrow: "VMShield", title: "Security", subtitle: "Isolation, egress and rollback evidence" },
  "/observability": { eyebrow: "Telemetry", title: "Observability", subtitle: "Cluster capacity and live telemetry" },
  "/automation": { eyebrow: "Forge Runtime", title: "Automation", subtitle: "Self-healing policies, alerts and audit trail" },
};

const TOAST_STYLE: Record<ToastTone, { border: string; icon: LucideIcon; iconClass: string }> = {
  success: { border: "rgba(110,231,183,0.38)", icon: CircleCheckBig, iconClass: "text-emerald-300" },
  error: { border: "rgba(253,164,175,0.42)", icon: CircleX, iconClass: "text-rose-300" },
  info: { border: "rgba(125,211,252,0.38)", icon: Info, iconClass: "text-sky-300" },
};

function Toasts() {
  const { toasts, dismissToast } = useApp();
  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed bottom-24 right-3 z-[70] flex w-[min(92vw,390px)] flex-col gap-2 lg:bottom-6 lg:right-6">
      {toasts.map((toast) => {
        const style = TOAST_STYLE[toast.tone];
        const Icon = style.icon;
        return (
          <div
            key={toast.id}
            className={cn(
              "toast-glass pointer-events-auto flex animate-toast-in items-start gap-2.5 rounded-2xl px-3.5 py-3",
            )}
            style={{ borderColor: style.border }}
          >
            <Icon size={16} className={cn("mt-0.5 shrink-0", style.iconClass)} />
            <p className="min-w-0 flex-1 text-[12.5px] leading-snug text-[#f8f2ea]">{toast.message}</p>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => dismissToast(toast.id)}
              className="shrink-0 rounded-full p-0.5 text-forge-faint transition hover:bg-white/10 hover:text-white"
            >
              <X size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

function isActivePath(pathname: string, to: string): boolean {
  if (to === "/") return pathname === "/";
  return pathname === to || pathname.startsWith(`${to}/`);
}

function TopBar() {
  const { state, connected, openNewWorkload, launchStressTest } = useApp();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [launching, setLaunching] = useState(false);
  const meta = state?.meta;
  const ready = meta?.status === "ready";
  const workloads = state?.workloads ?? [];
  const activeCount = workloads.filter((w) => ACTIVE_STATUSES.includes(w.status)).length;
  const stressRunning = (state?.stressRuns ?? []).some((run) => run.status === "running");
  const sandbox = meta?.mode === "sandbox";

  const runStress = async () => {
    if (stressRunning) {
      navigate("/stress-test");
      return;
    }
    if (!ready || launching) return;
    setLaunching(true);
    try {
      const run = await launchStressTest();
      if (run) navigate("/stress-test");
    } finally {
      setLaunching(false);
    }
  };

  return (
    <div className="fixed inset-x-0 top-0 z-40 px-3 pt-3 sm:px-5 sm:pt-4">
      <div className="topbar-glass mx-auto flex h-[58px] max-w-[1580px] items-center gap-2 rounded-full px-2.5 sm:px-3">
        <NavLink to="/" className="flex shrink-0 items-center gap-2.5 rounded-full py-1 pl-1 pr-2 outline-none">
          <BrandMark />
          <span className="hidden sm:block">
            <span className="block font-display text-[15.5px] font-semibold leading-none tracking-tight text-white">
              NexusForge
            </span>
            <span className="mt-1 block text-[9.5px] font-medium uppercase tracking-[0.18em] text-forge-faint">
              Execution control plane
            </span>
          </span>
        </NavLink>

        <nav className="mx-auto hidden min-w-0 items-center gap-0.5 lg:flex" aria-label="Primary">
          {NAV_ITEMS.map((item) => {
            const active = isActivePath(pathname, item.to);
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === "/"}
                className={cn(
                  "group relative inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-[12.5px] font-medium transition-all duration-200",
                  active
                    ? "bg-[#fffaf3] text-[#211610] shadow-[0_8px_24px_-10px_rgba(255,180,110,0.9),inset_0_-1px_0_rgba(120,80,40,0.16)]"
                    : "text-[#e2d6c9] hover:bg-white/[0.08] hover:text-white",
                )}
              >
                <Icon size={14} strokeWidth={2.1} className={active ? "text-[#c2571d]" : "text-[#c9b8a8] group-hover:text-[#ffcf94]"} />
                <span className="whitespace-nowrap">{item.label}</span>
                {item.to === "/workloads" && activeCount > 0 && (
                  <span
                    className={cn(
                      "ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[9.5px] font-semibold",
                      active ? "bg-[#211610] text-[#ffe2c4]" : "bg-[#ffb454]/20 text-[#ffcf94]",
                    )}
                  >
                    {activeCount}
                  </span>
                )}
                {item.to === "/stress-test" && stressRunning && (
                  <span className={cn("ml-0.5 h-1.5 w-1.5 animate-pulse rounded-full", active ? "bg-[#c2571d]" : "bg-[#ffb454]")} />
                )}
              </NavLink>
            );
          })}
        </nav>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <span
            className={cn(
              "hidden items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[11px] font-medium md:inline-flex",
              sandbox
                ? "border-amber-300/25 bg-amber-300/[0.09] text-amber-100"
                : "border-emerald-300/25 bg-emerald-300/[0.09] text-emerald-100",
            )}
            title={
              connected
                ? sandbox
                  ? "virtax/testing sandbox · SSE stream connected"
                  : "Live cluster · SSE stream connected"
                : "Reconnecting to the event stream"
            }
          >
            <span className="relative flex h-1.5 w-1.5">
              <span className={cn("absolute inline-flex h-full w-full animate-ping rounded-full opacity-60", sandbox ? "bg-amber-300" : "bg-emerald-300")} />
              <span className={cn("relative inline-flex h-1.5 w-1.5 rounded-full", sandbox ? "bg-amber-300" : "bg-emerald-300")} />
            </span>
            <span className="hidden xl:inline">{sandbox ? "Sandbox" : "Live cluster"}</span>
            <span className={cn("h-3 w-px", sandbox ? "bg-amber-200/25" : "bg-emerald-200/25")} />
            <span className={cn(connected ? "opacity-80" : "text-amber-200")}>{connected ? "live" : "reconnecting"}</span>
          </span>
          <button
            type="button"
            onClick={() => openNewWorkload()}
            disabled={!ready}
            title="New workload"
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/[0.14] bg-white/[0.06] text-[#f3e8dc] transition hover:border-white/25 hover:bg-white/[0.12] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Plus size={16} />
          </button>
          <Button
            variant={stressRunning ? "ghost" : "primary"}
            size="sm"
            onClick={() => void runStress()}
            disabled={(!ready || launching) && !stressRunning}
            className={cn("h-9 px-3.5", stressRunning && "border-amber-300/30 text-amber-100")}
          >
            {stressRunning ? (
              <>
                <LoaderCircle size={14} className="animate-spin" />
                <span className="hidden xl:inline">Stress test running</span>
                <span className="xl:hidden">Running</span>
              </>
            ) : launching ? (
              <>
                <Spinner className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">Launching…</span>
              </>
            ) : (
              <>
                <Zap size={14} />
                <span className="hidden xl:inline">Run stress test</span>
                <span className="xl:hidden">Stress test</span>
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Dock() {
  const { state } = useApp();
  const { pathname } = useLocation();
  const activeCount = (state?.workloads ?? []).filter((w) => ACTIVE_STATUSES.includes(w.status)).length;
  const stressRunning = (state?.stressRuns ?? []).some((run) => run.status === "running");
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-3 z-40 flex justify-center px-3 lg:hidden">
      <nav
        aria-label="Primary mobile"
        className="no-scrollbar pointer-events-auto flex max-w-full items-center gap-0.5 overflow-x-auto rounded-full border border-white/[0.13] bg-[#1b1410]/88 p-1.5 shadow-[0_24px_60px_-18px_rgba(0,0,0,0.9),inset_0_1px_0_rgba(255,244,230,0.12)] backdrop-blur-2xl"
      >
        {NAV_ITEMS.map((item) => {
          const active = isActivePath(pathname, item.to);
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === "/"}
              className={cn(
                "relative flex min-w-[46px] shrink-0 flex-col items-center gap-0.5 rounded-full px-1.5 py-1.5 text-[9.5px] font-semibold transition",
                active ? "bg-[#fffaf3] text-[#211610]" : "text-[#d8cabc] hover:bg-white/[0.08]",
              )}
            >
              <span className="relative">
                <Icon size={16} strokeWidth={2.1} className={active ? "text-[#c2571d]" : ""} />
                {item.to === "/workloads" && activeCount > 0 && (
                  <span className="absolute -right-1.5 -top-1 h-2 w-2 rounded-full bg-[#ffb454] ring-2 ring-[#1b1410]" />
                )}
                {item.to === "/stress-test" && stressRunning && (
                  <span className="absolute -right-1.5 -top-1 h-2 w-2 animate-pulse rounded-full bg-[#ffb454] ring-2 ring-[#1b1410]" />
                )}
              </span>
              {item.short}
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}

function PageHeader({ pathname }: { pathname: string }) {
  const { state } = useApp();
  const meta = PAGE_META[pathname] ?? { eyebrow: "NexusForge", title: "Control plane", subtitle: "" };
  const sandbox = state?.meta.mode === "sandbox";
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="h-1.5 w-1.5 rounded-full bg-[#ffb454] shadow-[0_0_10px_rgba(255,180,84,0.9)]" />
          <span className="eyebrow text-[#e7b98d]">{meta.eyebrow}</span>
        </div>
        <h1 className="mt-2 font-display text-[32px] font-medium leading-[0.98] tracking-[-0.035em] text-white sm:text-[40px]">
          {meta.title}
        </h1>
        <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-forge-muted">{meta.subtitle}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-forge-faint">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-white/[0.045] px-3 py-1.5 backdrop-blur">
          <span className={cn("h-1.5 w-1.5 rounded-full", sandbox ? "bg-amber-300" : "bg-emerald-300")} />
          {sandbox ? "virtax/testing sandbox" : "live cluster"}
        </span>
        <span className="hidden items-center gap-1.5 rounded-full border border-white/[0.1] bg-white/[0.045] px-3 py-1.5 font-mono backdrop-blur sm:inline-flex">
          virtax sdk {state?.meta.virtaxSdk ?? "0.1.19"}
        </span>
        <a
          href="https://github.com/boxd-sh/virtax"
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-white/[0.045] px-3 py-1.5 transition hover:border-white/25 hover:text-white"
        >
          <Github size={12} />
          boxd-sh/virtax
          <ArrowUpRight size={11} />
        </a>
      </div>
    </div>
  );
}

export function Layout() {
  const { state } = useApp();
  const { pathname } = useLocation();
  const meta = state?.meta;
  return (
    <div className="relative min-h-screen">
      <div className="forge-bg" />
      <div className="ambient-orb ambient-orb-a" />
      <div className="ambient-orb ambient-orb-b" />
      <div className="ambient-orb ambient-orb-c" />
      <div className="forge-grid" />
      <TopBar />
      <Dock />
      <main className="relative z-10 min-h-screen">
        <div className="mx-auto w-full max-w-[1560px] px-4 pb-32 pt-[88px] sm:px-6 sm:pt-[96px] lg:px-8 lg:pb-16">
          {meta && meta.status !== "ready" && (
            <div className="mb-5">
              {meta.status === "initializing" ? (
                <div className="flex items-center gap-2.5 rounded-2xl border border-sky-300/25 bg-sky-300/[0.07] px-4 py-3 text-[12px] text-sky-50 backdrop-blur">
                  <Spinner className="h-4 w-4 shrink-0" />
                  <span>
                    <span className="font-medium">Initializing control plane</span> — {meta.initMessage || "capturing the golden snapshot"}. This usually takes a few seconds.
                  </span>
                </div>
              ) : (
                <div className="flex items-start gap-2.5 rounded-2xl border border-rose-300/30 bg-rose-300/[0.08] px-4 py-3 text-[12px] text-rose-50 backdrop-blur">
                  <CircleX size={16} className="mt-0.5 shrink-0" />
                  <span>
                    <span className="font-medium">Control plane initialization failed</span> — {meta.initError ?? meta.initMessage ?? "unknown error"}. Check the server logs and Virtax credentials, then restart the server.
                  </span>
                </div>
              )}
            </div>
          )}
          {pathname !== "/" && <PageHeader pathname={pathname} />}
          <Outlet />
        </div>
        <footer className="mx-auto flex w-full max-w-[1560px] flex-wrap items-center justify-between gap-2 px-4 pb-8 text-[11px] text-forge-faint sm:px-6 lg:px-8">
          <span>NexusForge — Build. Execute. Secure. Recover.</span>
          <span className="font-mono">
            {import.meta.env.VITE_NF_VERSION ?? "v1.0"} · real Virtax SDK wire calls · sandbox telemetry is modeled
          </span>
        </footer>
      </main>
      <NewWorkloadModal />
      <WorkloadDrawer />
      <Toasts />
    </div>
  );
}
