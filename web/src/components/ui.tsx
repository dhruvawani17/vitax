import { useEffect, type ButtonHTMLAttributes, type ReactNode } from "react";
import {
  Bot,
  Check,
  CircleCheckBig,
  CircleX,
  Cpu,
  GitBranch,
  Globe,
  LoaderCircle,
  Lock,
  ShieldCheck,
  TriangleAlert,
  X,
  type LucideIcon,
} from "lucide-react";
import { cn, clamp } from "../lib/format";
import type { Engine, Environment, PolicyId, WorkloadStatus } from "../lib/types";
import { ENGINE_META, PHASE_META, POLICY_TONE, STATUS_META } from "../lib/theme";

export const ENGINE_ICONS: Record<Engine, LucideIcon> = {
  agentforge: Bot,
  flashci: GitBranch,
  vmshield: ShieldCheck,
  general: Cpu,
};

export function EngineIcon({ engine, size = "md" }: { engine: Engine; size?: "sm" | "md" | "lg" }) {
  const meta = ENGINE_META[engine];
  const Icon = ENGINE_ICONS[engine];
  const box = size === "sm" ? "h-6 w-6 rounded-lg" : size === "lg" ? "h-11 w-11 rounded-full" : "h-8 w-8 rounded-full";
  const icon = size === "sm" ? 13 : size === "lg" ? 19 : 15;
  return (
    <span className={cn("inline-flex shrink-0 items-center justify-center border", box, meta.bg, meta.border, meta.text)}>
      <Icon size={icon} strokeWidth={2.1} />
    </span>
  );
}

export function Pill({
  children,
  className,
  dot,
  pulse,
}: {
  children: ReactNode;
  className?: string;
  dot?: string;
  pulse?: boolean;
}) {
  return (
    <span className={cn("chip border", className)}>
      {dot && (
        <span className={cn("inline-block h-1.5 w-1.5 shrink-0 rounded-full", dot, pulse && "animate-pulse")} />
      )}
      {children}
    </span>
  );
}

export function StatusPill({ status, className }: { status: WorkloadStatus; className?: string }) {
  const meta = STATUS_META[status];
  return (
    <Pill className={cn(meta.text, meta.bg, meta.border, className)} dot={meta.dot} pulse={meta.pulse}>
      {meta.label}
    </Pill>
  );
}

export function PhasePill({ phase, className }: { phase: Environment["phase"]; className?: string }) {
  const meta = PHASE_META[phase];
  return (
    <Pill className={cn(meta.text, meta.bg, meta.border, className)} dot={meta.dot} pulse={meta.pulse}>
      {meta.label}
    </Pill>
  );
}

export function PolicyChip({
  policyId,
  label,
  className,
}: {
  policyId: PolicyId;
  label?: string;
  className?: string;
}) {
  const tone = POLICY_TONE[policyId] ?? POLICY_TONE.open;
  const Icon = policyId === "strict" ? Lock : policyId === "open" ? Globe : ShieldCheck;
  return (
    <span className={cn("chip border", tone.text, tone.bg, tone.border, className)}>
      <Icon size={11} strokeWidth={2.4} />
      {label ?? policyId}
    </span>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle className={cn("h-4 w-4 animate-spin", className)} strokeWidth={2.4} />;
}

export function Panel({
  children,
  className,
  interactive,
}: {
  children: ReactNode;
  className?: string;
  interactive?: boolean;
}) {
  return <div className={cn("panel", interactive && "panel-interactive", className)}>{children}</div>;
}

export function PanelHeader({
  title,
  subtitle,
  icon: Icon,
  action,
  className,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: LucideIcon;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-start justify-between gap-3 px-5 pt-4 pb-3", className)}>
      <div className="flex min-w-0 items-start gap-2.5">
        {Icon && (
          <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#ffcf94]/20 bg-gradient-to-br from-[#ffb454]/20 to-[#ff7a45]/[0.06] text-[#ffcf94] shadow-[inset_0_1px_0_rgba(255,248,240,0.14)]">
            <Icon size={14} strokeWidth={2.2} />
          </span>
        )}
        <div className="min-w-0">
          <h2 className="font-display text-[15px] font-semibold tracking-tight text-white">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs leading-relaxed text-forge-muted">{subtitle}</p>}
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  accent = "text-forge-accent",
  onClick,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  icon?: LucideIcon;
  accent?: string;
  onClick?: () => void;
  className?: string;
}) {
  const content = (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="pt-1 text-[10.5px] font-semibold uppercase tracking-[0.13em] text-forge-faint">{label}</span>
        {Icon && (
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/[0.1] bg-white/[0.055] shadow-[inset_0_1px_0_rgba(255,248,240,0.1)]">
            <Icon size={15} className={accent} strokeWidth={2.2} />
          </span>
        )}
      </div>
      <div className="mt-1 font-display text-[30px] font-medium leading-none tracking-[-0.03em] text-white sm:text-[32px]">{value}</div>
      {hint && <div className="mt-2.5 text-[11.5px] leading-snug text-forge-muted">{hint}</div>}
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={cn("panel panel-interactive px-4 py-4 text-left", className)}
      >
        {content}
      </button>
    );
  }
  return <div className={cn("panel px-4 py-4", className)}>{content}</div>;
}

export function RadialGauge({
  value,
  size = 104,
  stroke = 8,
  tone = "#ffb454",
  label,
  sublabel,
  className,
}: {
  value: number;
  size?: number;
  stroke?: number;
  tone?: string;
  label?: ReactNode;
  sublabel?: ReactNode;
  className?: string;
}) {
  const pct = clamp(value, 0, 100);
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div className={cn("relative inline-flex shrink-0 items-center justify-center", className)} style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="ring-track" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={stroke}
          stroke={tone}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c - (c * pct) / 100}
          className="ring-value"
          style={{ filter: `drop-shadow(0 0 8px ${tone}66)` }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="font-display text-[20px] font-semibold leading-none tracking-tight text-white">{label ?? `${Math.round(pct)}%`}</span>
        {sublabel && <span className="mt-1 text-[9px] font-semibold uppercase tracking-[0.12em] text-forge-faint">{sublabel}</span>}
      </div>
    </div>
  );
}

const BAR_TONES: Record<string, string> = {
  teal: "bg-teal-400",
  sky: "bg-sky-400",
  amber: "bg-amber-400",
  rose: "bg-rose-400",
  violet: "bg-violet-400",
  indigo: "bg-indigo-400",
  emerald: "bg-emerald-400",
  slate: "bg-slate-500",
};

export function ProgressBar({
  value,
  tone = "teal",
  className,
}: {
  value: number;
  tone?: keyof typeof BAR_TONES | string;
  className?: string;
}) {
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]", className)}>
      <div
        className={cn("h-full rounded-full transition-[width] duration-500 ease-out", BAR_TONES[tone] ?? BAR_TONES.teal)}
        style={{ width: `${clamp(value, 0, 100)}%` }}
      />
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-300",
        checked ? "border-teal-300/40 bg-teal-400/80" : "border-white/10 bg-white/[0.08]",
        disabled && "cursor-not-allowed opacity-50",
      )}
    >
      <span
        className={cn(
          "inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform",
          checked ? "translate-x-[22px]" : "translate-x-[3px]",
        )}
      />
    </button>
  );
}

export function Button({
  children,
  className,
  variant = "ghost",
  size = "md",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "ghost" | "danger";
  size?: "md" | "sm" | "xs";
}) {
  return (
    <button
      type="button"
      className={cn(
        "btn",
        variant === "primary" && "btn-primary",
        variant === "ghost" && "btn-ghost",
        variant === "danger" && "btn-danger",
        size === "sm" && "btn-sm",
        size === "xs" && "btn-xs",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export function IconButton({
  children,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={cn("icon-btn", className)} {...rest}>
      {children}
    </button>
  );
}

export function useEscape(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", handler);
      document.body.style.overflow = previous;
    };
  }, [open, onClose]);
}

const MODAL_SIZES: Record<string, string> = {
  sm: "max-w-md",
  md: "max-w-xl",
  lg: "max-w-3xl",
  xl: "max-w-5xl",
};

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  icon,
  children,
  footer,
  size = "md",
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: keyof typeof MODAL_SIZES;
}) {
  useEscape(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4 sm:items-center sm:p-6">
      <button
        type="button"
        aria-label="Close dialog"
        className="fixed inset-0 animate-fade-in cursor-default bg-black/70 backdrop-blur-md"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        className={cn(
          "glass-strong relative my-auto w-full animate-pop-in overflow-hidden rounded-[28px] shadow-[0_40px_120px_-30px_rgba(0,0,0,0.95)]",
          MODAL_SIZES[size],
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.07] px-5 py-4">
          <div className="flex min-w-0 items-start gap-3">
            {icon}
            <div className="min-w-0">
              <h2 className="font-display text-lg font-semibold tracking-tight text-white">{title}</h2>
              {subtitle && <p className="mt-1 text-xs leading-relaxed text-forge-muted">{subtitle}</p>}
            </div>
          </div>
          <IconButton onClick={onClose} aria-label="Close">
            <X size={16} />
          </IconButton>
        </div>
        <div className="max-h-[72vh] overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-white/[0.07] bg-black/20 px-5 py-3.5">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function Drawer({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  useEscape(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50">
      <button
        type="button"
        aria-label="Close details"
        className="absolute inset-0 animate-fade-in cursor-default bg-black/60 backdrop-blur-md"
        onClick={onClose}
      />
      <aside
        role="dialog"
        aria-modal="true"
        className="glass-strong absolute right-0 top-0 flex h-full w-full max-w-[640px] animate-slide-in-right flex-col rounded-l-[28px] shadow-[-30px_0_80px_-30px_rgba(0,0,0,0.9)]"
      >
        {children}
      </aside>
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel = "Confirm",
  danger,
  busy,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      size="sm"
      icon={
        <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-rose-400/25 bg-rose-400/10 text-rose-300">
          <TriangleAlert size={17} />
        </span>
      }
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button variant={danger ? "danger" : "primary"} size="sm" onClick={onConfirm} disabled={busy}>
            {busy && <Spinner className="h-3.5 w-3.5" />}
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="text-sm leading-relaxed text-slate-300">{body}</div>
    </Modal>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  body,
  action,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  body?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center justify-center px-6 py-10 text-center", className)}>
      {Icon && (
        <span className="mb-3 inline-flex h-11 w-11 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.03] text-forge-faint">
          <Icon size={20} strokeWidth={1.9} />
        </span>
      )}
      <h3 className="font-display text-sm font-semibold text-white">{title}</h3>
      {body && <p className="mt-1 max-w-md text-xs leading-relaxed text-forge-muted">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function CheckMark({ passed, size = 14 }: { passed: boolean; size?: number }) {
  return passed ? (
    <CircleCheckBig size={size} className="text-emerald-400" strokeWidth={2.3} />
  ) : (
    <CircleX size={size} className="text-rose-400" strokeWidth={2.3} />
  );
}

export function Dash() {
  return <span className="text-forge-faint">—</span>;
}

export function CheckIcon({ className }: { className?: string }) {
  return <Check className={cn("h-3.5 w-3.5", className)} strokeWidth={2.8} />;
}

export function ChartTip({
  active,
  payload,
  label,
  formatter,
}: {
  active?: boolean;
  payload?: { name?: string; value?: number | string; color?: string; dataKey?: string }[];
  label?: string | number;
  formatter?: (value: number | string, key?: string) => string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="glass-strong rounded-2xl px-3 py-2 text-xs shadow-2xl">
      {label !== undefined && <div className="mb-1 font-mono text-[10.5px] text-forge-faint">{label}</div>}
      <div className="space-y-1">
        {payload.map((entry, index) => (
          <div key={index} className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-forge-muted">
              <span className="inline-block h-2 w-2 rounded-sm" style={{ background: entry.color }} />
              {entry.name}
            </span>
            <span className="font-mono text-[11.5px] font-medium text-white">
              {formatter ? formatter(entry.value ?? "—", entry.dataKey) : entry.value}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
