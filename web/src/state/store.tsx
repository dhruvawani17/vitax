import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api, eventsUrl, getAuthToken, setAuthToken } from "../lib/api";
import { errorMessage } from "../lib/format";
import type { AppState, BusEvent, Engine, StressRun, Workload } from "../lib/types";

export type ToastTone = "success" | "error" | "info";

export interface Toast {
  id: number;
  message: string;
  tone: ToastTone;
}

type Action =
  | { kind: "snapshot"; state: AppState }
  | { kind: "event"; event: BusEvent };

function upsert<T extends { id: string }>(list: T[], item: T, prepend = false): T[] {
  const index = list.findIndex((entry) => entry.id === item.id);
  if (index >= 0) {
    const next = list.slice();
    next[index] = item;
    return next;
  }
  return prepend ? [item, ...list] : [...list, item];
}

export function applyEvent(state: AppState, event: BusEvent): AppState {
  switch (event.type) {
    case "meta.updated":
      return { ...state, meta: event.payload };
    case "workload.updated": {
      const existing = state.workloads.some((w) => w.id === event.payload.id);
      const workloads = upsert(state.workloads, event.payload, !existing);
      return { ...state, workloads };
    }
    case "workload.removed":
      return { ...state, workloads: state.workloads.filter((w) => w.id !== event.payload.id) };
    case "environment.updated": {
      const existing = state.environments.some((e) => e.id === event.payload.id);
      return { ...state, environments: upsert(state.environments, event.payload, !existing) };
    }
    case "environment.removed":
      return { ...state, environments: state.environments.filter((e) => e.id !== event.payload.id) };
    case "template.updated": {
      const existing = state.templates.some((t) => t.id === event.payload.id);
      return { ...state, templates: upsert(state.templates, event.payload, !existing) };
    }
    case "template.removed":
      return { ...state, templates: state.templates.filter((t) => t.id !== event.payload.id) };
    case "telemetry.updated":
      return {
        ...state,
        hosts: event.payload.hosts,
        cluster: event.payload.cluster,
        metrics: event.payload.metrics,
      };
    case "audit.created": {
      if (state.audit.some((a) => a.id === event.payload.id)) return state;
      return { ...state, audit: [event.payload, ...state.audit].slice(0, 320) };
    }
    case "alert.created": {
      const existing = state.alerts.some((a) => a.id === event.payload.id);
      return { ...state, alerts: existing ? state.alerts : [event.payload, ...state.alerts].slice(0, 80) };
    }
    case "alert.updated":
      return { ...state, alerts: upsert(state.alerts, event.payload) };
    case "alerts.cleared": {
      const ids = new Set(event.payload.ids);
      const now = Date.now();
      return {
        ...state,
        alerts: state.alerts.map((alert) =>
          ids.has(alert.id) && !alert.resolvedAt ? { ...alert, resolvedAt: now } : alert,
        ),
      };
    }
    case "settings.updated":
      return { ...state, settings: event.payload, meta: { ...state.meta, maxConcurrent: event.payload.maxConcurrent } };
    case "stress.updated": {
      const rest = state.stressRuns.filter((run) => run.id !== event.payload.id);
      const stressRuns = [event.payload, ...rest].sort((a, b) => b.startedAt - a.startedAt).slice(0, 10);
      return { ...state, stressRuns };
    }
    default:
      return state;
  }
}

function reducer(state: AppState | null, action: Action): AppState | null {
  if (action.kind === "snapshot") return action.state;
  if (!state) return state;
  return applyEvent(state, action.event);
}

interface AppContextValue {
  state: AppState | null;
  loading: boolean;
  error: string | null;
  connected: boolean;
  authToken: string;
  saveAuthToken: (token: string) => void;
  refresh: () => Promise<void>;
  toasts: Toast[];
  toast: (message: string, tone?: ToastTone) => void;
  dismissToast: (id: number) => void;
  newWorkloadOpen: boolean;
  newWorkloadEngine: Engine | null;
  openNewWorkload: (engine?: Engine) => void;
  closeNewWorkload: () => void;
  selectedWorkloadId: string | null;
  openWorkload: (id: string) => void;
  closeWorkload: () => void;
  launchStressTest: () => Promise<StressRun | null>;
}

const AppContext = createContext<AppContextValue | null>(null);

const SSE_EVENTS: BusEvent["type"][] = [
  "meta.updated",
  "workload.updated",
  "workload.removed",
  "environment.updated",
  "environment.removed",
  "template.updated",
  "template.removed",
  "telemetry.updated",
  "alert.created",
  "alert.updated",
  "audit.created",
  "settings.updated",
  "stress.updated",
  "alerts.cleared",
];

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [authToken, setAuthTokenState] = useState<string>(() => getAuthToken());
  const [newWorkloadOpen, setNewWorkloadOpen] = useState(false);
  const [newWorkloadEngine, setNewWorkloadEngine] = useState<Engine | null>(null);
  const [selectedWorkloadId, setSelectedWorkloadId] = useState<string | null>(null);
  const toastId = useRef(0);
  const stateRef = useRef<AppState | null>(null);
  stateRef.current = state;

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const snapshot = await api.getState();
      dispatch({ kind: "snapshot", state: snapshot });
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const saveAuthToken = useCallback((token: string) => {
    setAuthToken(token);
    setAuthTokenState(token.trim());
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const toast = useCallback(
    (message: string, tone: ToastTone = "info") => {
      const id = ++toastId.current;
      setToasts((current) => [...current.slice(-3), { id, message, tone }]);
      window.setTimeout(() => {
        setToasts((current) => current.filter((item) => item.id !== id));
      }, tone === "error" ? 6500 : 4200);
    },
    [],
  );

  // Initial snapshot.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  // SSE live stream with automatic reconnect (EventSource retries on its own, we re-sync on open).
  useEffect(() => {
    let source: EventSource | null = null;
    const handlers: { type: string; handler: (event: Event) => void }[] = [];
    try {
      source = new EventSource(eventsUrl());
      source.onopen = () => {
        setConnected(true);
        void refresh();
      };
      source.onerror = () => {
        setConnected(false);
      };
      for (const type of SSE_EVENTS) {
        const handler = (raw: Event) => {
          const message = raw as MessageEvent<string>;
          try {
            const payload = JSON.parse(message.data);
            const event = { type, payload } as BusEvent;
            dispatch({ kind: "event", event });
            if (type === "meta.updated" && (payload as { status?: string }).status === "ready") {
              void refresh();
            }
          } catch {
            // ignore malformed frames; next snapshot will reconcile
          }
        };
        handlers.push({ type, handler });
        source.addEventListener(type, handler);
      }
    } catch {
      setConnected(false);
    }
    return () => {
      if (source) {
        for (const { type, handler } of handlers) source.removeEventListener(type, handler);
        source.close();
      }
    };
  }, [refresh, authToken]);

  // Poll while the control plane is bootstrapping.
  const metaStatus = state?.meta.status;
  useEffect(() => {
    if (metaStatus !== "initializing") return;
    const timer = window.setInterval(() => {
      void refresh();
    }, 800);
    return () => window.clearInterval(timer);
  }, [metaStatus, refresh]);

  const openNewWorkload = useCallback((engine?: Engine) => {
    setNewWorkloadEngine(engine ?? null);
    setNewWorkloadOpen(true);
  }, []);
  const closeNewWorkload = useCallback(() => setNewWorkloadOpen(false), []);
  const openWorkload = useCallback((id: string) => setSelectedWorkloadId(id), []);
  const closeWorkload = useCallback(() => setSelectedWorkloadId(null), []);

  const launchStressTest = useCallback(async (): Promise<StressRun | null> => {
    try {
      const { run } = await api.startStressTest();
      dispatch({ kind: "event", event: { type: "stress.updated", payload: run } });
      toast(`Stress run launched · ${run.config.total} workloads across 4 engines`, "success");
      return run;
    } catch (err) {
      toast(errorMessage(err), "error");
      return null;
    }
  }, [toast]);

  const value = useMemo<AppContextValue>(
    () => ({
      state,
      loading,
      error,
      connected,
      authToken,
      saveAuthToken,
      refresh,
      toasts,
      toast,
      dismissToast,
      newWorkloadOpen,
      newWorkloadEngine,
      openNewWorkload,
      closeNewWorkload,
      selectedWorkloadId,
      openWorkload,
      closeWorkload,
      launchStressTest,
    }),
    [
      state,
      loading,
      error,
      connected,
      authToken,
      saveAuthToken,
      refresh,
      toasts,
      toast,
      dismissToast,
      newWorkloadOpen,
      newWorkloadEngine,
      openNewWorkload,
      closeNewWorkload,
      selectedWorkloadId,
      openWorkload,
      closeWorkload,
      launchStressTest,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) throw new Error("useApp must be used inside AppProvider");
  return context;
}

/** Re-renders on an interval so live timers and relative timestamps stay fresh. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** Convenience selector for the global workload drawer. */
export function useSelectedWorkload(): Workload | null {
  const { state, selectedWorkloadId } = useApp();
  if (!state || !selectedWorkloadId) return null;
  return state.workloads.find((w) => w.id === selectedWorkloadId) ?? null;
}
