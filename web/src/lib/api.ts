import type { AppState, Environment, StressRun, Template, Workload } from "./types";

const TOKEN_KEY = "nexusforge_token";

export function getAuthToken(): string {
  try {
    return window.localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setAuthToken(token: string): void {
  try {
    if (token.trim()) window.localStorage.setItem(TOKEN_KEY, token.trim());
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // localStorage unavailable (private mode); auth token simply is not persisted
  }
}

export function authHeaders(): Record<string, string> {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function eventsUrl(): string {
  const token = getAuthToken();
  return token ? `/api/events?token=${encodeURIComponent(token)}` : "/api/events";
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...authHeaders(),
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new Error("Cannot reach the NexusForge API — is the server running on port 8787?");
  }
  let data: unknown = null;
  const text = await response.text();
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const message =
      (data as { error?: string } | null)?.error ??
      (text.trim().length > 0 ? text.trim().slice(0, 200) : `Request failed (${response.status})`);
    throw new Error(message);
  }
  return data as T;
}

export const api = {
  getState: () => request<AppState>("/api/state"),

  createWorkload: (input: Record<string, unknown>) =>
    request<{ workload: Workload }>("/api/workloads", { method: "POST", body: JSON.stringify(input) }),
  cancelWorkload: (id: string) =>
    request<{ workload: Workload }>(`/api/workloads/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
  retryWorkload: (id: string) =>
    request<{ workload: Workload }>(`/api/workloads/${encodeURIComponent(id)}/retry`, { method: "POST" }),

  createEnvironment: (input: Record<string, unknown>) =>
    request<{ environment: Environment }>("/api/environments", { method: "POST", body: JSON.stringify(input) }),
  environmentAction: (id: string, action: string) =>
    request<{ environment: Environment }>(`/api/environments/${encodeURIComponent(id)}/${action}`, { method: "POST" }),
  migrateEnvironment: (id: string, to?: string) =>
    request<{ environment: Environment; movedFrom: string; movedTo: string }>(
      `/api/environments/${encodeURIComponent(id)}/migrate`,
      { method: "POST", ...(to ? { body: JSON.stringify({ to }) } : {}) },
    ),
  snapshotEnvironment: (id: string) =>
    request<{ template: Template }>(`/api/environments/${encodeURIComponent(id)}/snapshot`, { method: "POST" }),
  cloneEnvironment: (id: string) =>
    request<{ environment: Environment; template: Template }>(`/api/environments/${encodeURIComponent(id)}/clone`, {
      method: "POST",
    }),
  terminateEnvironment: (id: string) =>
    request<{ removed: string }>(`/api/environments/${encodeURIComponent(id)}`, { method: "DELETE" }),

  cloneTemplate: (id: string, input: Record<string, unknown> = {}) =>
    request<{ environment: Environment }>(`/api/templates/${encodeURIComponent(id)}/clone`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  deleteTemplate: (id: string) =>
    request<{ removed: string }>(`/api/templates/${encodeURIComponent(id)}`, { method: "DELETE" }),

  updateSettings: (settings: Record<string, unknown>) =>
    request<{ settings: AppState["settings"] }>("/api/settings", { method: "PUT", body: JSON.stringify(settings) }),
  clearAlerts: () => request<{ cleared: number }>("/api/alerts/clear", { method: "POST" }),

  startStressTest: () => request<{ run: StressRun }>("/api/stress-test", { method: "POST" }),
  latestStressTest: () => request<{ run: StressRun | null }>("/api/stress-test/latest"),
};
