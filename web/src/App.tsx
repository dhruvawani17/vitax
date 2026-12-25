import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { KeyRound, LoaderCircle, RefreshCw, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { BrandMark, Layout } from "./components/Layout";
import { Button } from "./components/ui";
import { errorMessage } from "./lib/format";
import { Automation } from "./pages/Automation";
import { Environments } from "./pages/Environments";
import { Observability } from "./pages/Observability";
import { Overview } from "./pages/Overview";
import { Security } from "./pages/Security";
import { StressTest } from "./pages/StressTest";
import { Workloads } from "./pages/Workloads";
import { AppProvider, useApp } from "./state/store";

function BootScreen() {
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-4">
      <div className="forge-bg" />
      <div className="forge-grid" />
      <div className="relative z-10 w-full max-w-md animate-pop-in text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center">
          <BrandMark className="h-14 w-14 rounded-2xl" />
        </div>
        <h1 className="mt-5 font-display text-[26px] font-semibold tracking-tight text-white">
          Nexus<span className="gradient-text">Forge</span>
        </h1>
        <p className="mt-1.5 text-[12.5px] text-forge-muted">Build. Execute. Secure. Recover.</p>
        <div className="panel mt-6 flex items-center gap-3 px-4 py-3.5 text-left">
          <LoaderCircle size={18} className="shrink-0 animate-spin text-teal-300" />
          <div>
            <div className="text-[12.5px] font-medium text-slate-100">Connecting to the control plane…</div>
            <div className="mt-0.5 text-[11px] text-forge-faint">
              Loading cluster inventory, the golden snapshot and any recent stress runs.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function ErrorScreen({ message, onRetry, retrying }: { message: string; onRetry: () => void; retrying: boolean }) {
  const { authToken, saveAuthToken, refresh } = useApp();
  const [token, setToken] = useState(authToken);
  const authError = /auth|token|401/i.test(message);
  const applyToken = () => {
    saveAuthToken(token);
    window.setTimeout(() => void refresh(), 50);
  };
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-4">
      <div className="forge-bg" />
      <div className="forge-grid" />
      <div className="relative z-10 w-full max-w-md animate-pop-in text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center">
          <BrandMark className="h-14 w-14 rounded-2xl" />
        </div>
        <h1 className="mt-5 font-display text-[24px] font-semibold tracking-tight text-white">Control plane unreachable</h1>
        <p className="mt-2 text-[12.5px] leading-relaxed text-forge-muted">{message}</p>
        <div className="panel mt-5 rounded-xl px-4 py-3 text-left text-[11.5px] leading-relaxed text-forge-muted">
          <div className="mb-1 flex items-center gap-1.5 font-medium text-amber-200">
            <TriangleAlert size={13} /> Start the API server
          </div>
          From the repository root run <span className="code-block mt-1.5 block whitespace-pre-wrap">pnpm dev</span> or{" "}
          <span className="font-mono text-slate-300">pnpm --filter @nexusforge/server start</span>. The server listens on port 8787
          and the web dev server proxies <span className="font-mono">/api</span> and <span className="font-mono">/metrics</span> to
          it.
        </div>
        {authError && (
          <div className="panel mt-4 rounded-xl px-4 py-3.5 text-left">
            <div className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-amber-200">
              <KeyRound size={13} /> API token required / rejected
            </div>
            <p className="mb-2 text-[11px] leading-relaxed text-forge-muted">
              This server has token authentication enabled. Enter a token from <span className="font-mono text-slate-300">NF_AUTH_TOKENS</span> or{" "}
              <span className="font-mono text-slate-300">NF_API_TOKEN</span>.
            </p>
            <div className="flex items-center gap-2">
              <input
                type="password"
                className="input min-w-0 flex-1 font-mono text-[11.5px]"
                placeholder="Bearer token"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") applyToken();
                }}
              />
              <Button variant="primary" size="sm" onClick={applyToken} disabled={!token.trim()}>
                Save & retry
              </Button>
            </div>
          </div>
        )}
        <Button variant="primary" size="md" className="mt-4" onClick={onRetry} disabled={retrying}>
          {retrying ? <LoaderCircle size={14} className="animate-spin" /> : <RefreshCw size={14} />}
          Retry connection
        </Button>
      </div>
    </div>
  );
}

function Shell() {
  const { state, loading, error, refresh } = useApp();

  if (!state) {
    if (loading) return <BootScreen />;
    return <ErrorScreen message={error ?? "Unknown error"} onRetry={() => void refresh()} retrying={loading} />;
  }

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={<Overview />} />
        <Route path="/workloads" element={<Workloads />} />
        <Route path="/environments" element={<Environments />} />
        <Route path="/stress-test" element={<StressTest />} />
        <Route path="/security" element={<Security />} />
        <Route path="/observability" element={<Observability />} />
        <Route path="/automation" element={<Automation />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <Shell />
      </AppProvider>
    </BrowserRouter>
  );
}
