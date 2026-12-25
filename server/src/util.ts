import { randomBytes } from "node:crypto";
import type { EgressRule } from "./types.js";

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function rid(prefix: string): string {
  return `${prefix}_${randomBytes(6).toString("hex")}`;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function round(value: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function fmtMs(ms: number | undefined): string {
  if (ms === undefined || Number.isNaN(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function fmtBytes(bytes: number | undefined): string {
  if (bytes === undefined || Number.isNaN(bytes)) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

type PortableRule = {
  action: "allow" | "deny";
  to: string;
  protocol?: "tcp" | "udp" | "icmp";
  ports: { from: number; to: number }[];
};

function normalizeRules(rules: readonly (EgressRule | Record<string, unknown>)[]): PortableRule[] {
  return rules.map((raw) => {
    const rule = raw as Record<string, unknown>;
    const rawPorts = (Array.isArray(rule.ports) ? rule.ports : []) as unknown[];
    const ports = rawPorts
      .map((port) => {
        if (typeof port === "number") return { from: port, to: port };
        const range = port as { from?: number; to?: number };
        return { from: Number(range.from ?? 0), to: Number(range.to ?? range.from ?? 0) };
      })
      .sort((a, b) => a.from - b.from || a.to - b.to);
    return {
      action: rule.action === "allow" ? "allow" : "deny",
      to: String(rule.to ?? ""),
      ...(rule.protocol ? { protocol: rule.protocol as PortableRule["protocol"] } : {}),
      ports,
    };
  });
}

/** Compares the egress rules read back from a machine's net device with the policy we attached. */
export function egressEquals(actual: unknown, expected: true | readonly EgressRule[]): boolean {
  if (expected === true) return actual === true;
  if (!Array.isArray(actual)) return false;
  try {
    return JSON.stringify(normalizeRules(actual)) === JSON.stringify(normalizeRules(expected));
  } catch {
    return false;
  }
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[index] ?? 0);
}

export function average(values: number[]): number {
  if (values.length === 0) return 0;
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}
