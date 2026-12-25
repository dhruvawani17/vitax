import type { EgressRule, Engine, PolicyId, SecurityPolicy } from "./types.js";

export const POLICIES: SecurityPolicy[] = [
  {
    id: "strict",
    name: "Strict isolation",
    short: "Zero egress · snapshot + rollback",
    description:
      "Air-gapped execution. No outbound traffic is permitted, a snapshot is captured before execution, and the environment is rolled back to that clean snapshot afterwards.",
    egressMode: "deny-all",
    rules: [{ action: "deny", to: "0.0.0.0/0" }],
    snapshotBeforeRun: true,
    rollbackAfterRun: true,
    networkIsolation: true,
    color: "#ff8f66",
    defaultsFor: ["vmshield"],
  },
  {
    id: "registry",
    name: "Registry & API allowlist",
    short: "HTTPS + DNS only",
    description:
      "AI agents and tooling can reach HTTPS endpoints and DNS for package registries and model APIs. Every other outbound connection is denied.",
    egressMode: "allowlist",
    rules: [
      { action: "allow", to: "0.0.0.0/0", protocol: "tcp", ports: [443] },
      { action: "allow", to: "0.0.0.0/0", protocol: "udp", ports: [53] },
      { action: "deny", to: "0.0.0.0/0" },
    ],
    snapshotBeforeRun: false,
    rollbackAfterRun: false,
    networkIsolation: true,
    color: "#b79cff",
    defaultsFor: ["agentforge"],
  },
  {
    id: "ci",
    name: "CI standard",
    short: "Git + HTTPS + DNS",
    description:
      "Build runners can clone repositories over HTTPS, SSH or git protocol and pull dependencies over HTTPS. All other egress is blocked.",
    egressMode: "allowlist",
    rules: [
      { action: "allow", to: "0.0.0.0/0", protocol: "tcp", ports: [443, 22, 9418] },
      { action: "allow", to: "0.0.0.0/0", protocol: "udp", ports: [53] },
      { action: "deny", to: "0.0.0.0/0" },
    ],
    snapshotBeforeRun: false,
    rollbackAfterRun: false,
    networkIsolation: true,
    color: "#5de4ff",
    defaultsFor: ["flashci"],
  },
  {
    id: "open",
    name: "Open sandbox",
    short: "Unrestricted egress",
    description:
      "General-purpose development environments with unrestricted outbound networking. Still isolated inside its own microVM and dedicated Virtax network.",
    egressMode: "unrestricted",
    rules: [],
    snapshotBeforeRun: false,
    rollbackAfterRun: false,
    networkIsolation: true,
    color: "#c8f65a",
    defaultsFor: ["general"],
  },
];

export function getPolicy(id: string | undefined): SecurityPolicy {
  return POLICIES.find((policy) => policy.id === id) ?? POLICIES[0]!;
}

export function policyForEngine(engine: Engine): PolicyId {
  switch (engine) {
    case "agentforge":
      return "registry";
    case "flashci":
      return "ci";
    case "vmshield":
      return "strict";
    case "general":
    default:
      return "open";
  }
}

/**
 * The egress value handed to Virtax's net device. `true` means everything,
 * an array of rules is an ordered outbound firewall evaluated by eBPF.
 */
export function egressFor(policy: SecurityPolicy): true | EgressRule[] {
  if (policy.egressMode === "unrestricted") return true;
  return policy.rules.map((rule) => ({ ...rule, ports: rule.ports ? [...rule.ports] : undefined }));
}

export function normalizeEngine(value: unknown): Engine | undefined {
  return value === "agentforge" || value === "flashci" || value === "vmshield" || value === "general" ? value : undefined;
}
