import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

/**
 * Token-based authentication + role-based access control.
 *
 * Disabled by default so the local sandbox demo works without setup. Configure
 * either:
 *   NF_AUTH_TOKENS="<token>:<viewer|operator|admin>[:<name>],..."  (or JSON array)
 *   NF_API_TOKEN="<token>"                                        (admin)
 * When at least one token is configured every /api and /metrics request must
 * present `Authorization: Bearer <token>` or `X-API-Key: <token>` (the SSE
 * stream and /metrics also accept `?token=<token>` because EventSource and
 * Prometheus scrapes cannot always set headers).
 */

export type Role = "viewer" | "operator" | "admin";

export interface Principal {
  name: string;
  role: Role;
  /** True when authentication is disabled and everyone is a local admin. */
  open?: boolean;
}

interface TokenEntry extends Principal {
  token: string;
}

function isRole(value: string): value is Role {
  return value === "viewer" || value === "operator" || value === "admin";
}

let cachedRaw: string | undefined;
let cachedEntries: TokenEntry[] = [];

/** Reads NF_AUTH_TOKENS / NF_API_TOKEN. Results are cached per raw env value. */
export function loadTokenEntries(): TokenEntry[] {
  const raw = `${process.env.NF_AUTH_TOKENS ?? ""}\u0000${process.env.NF_API_TOKEN ?? ""}`;
  if (raw === cachedRaw) return cachedEntries;
  cachedRaw = raw;
  const entries: TokenEntry[] = [];
  const many = process.env.NF_AUTH_TOKENS?.trim();
  if (many) {
    if (many.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(many);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            const record = item as { token?: unknown; role?: unknown; name?: unknown };
            const role = typeof record.role === "string" ? record.role.toLowerCase() : "";
            if (typeof record.token === "string" && record.token.length >= 8 && isRole(role)) {
              entries.push({
                token: record.token,
                role,
                name: typeof record.name === "string" && record.name.trim() ? record.name.trim() : `token-${entries.length + 1}`,
              });
            } else {
              console.warn("[nexusforge] ignoring NF_AUTH_TOKENS JSON entry: needs token (8+ chars) and role viewer|operator|admin");
            }
          }
        }
      } catch {
        console.warn("[nexusforge] NF_AUTH_TOKENS is not valid JSON — auth entries ignored");
      }
    } else {
      for (const [index, part] of many.split(/[\n;,]+/).map((s) => s.trim()).filter(Boolean).entries()) {
        // Format: token:role[:name]. Tokens must not contain ':'.
        const pieces = part.split(":");
        const token = pieces[0]?.trim() ?? "";
        const role = (pieces[1] ?? "").trim().toLowerCase();
        const name = pieces.slice(2).join(":").trim() || `token-${index + 1}`;
        if (token.length >= 8 && isRole(role)) {
          entries.push({ token, role, name });
        } else {
          console.warn(
            `[nexusforge] ignoring NF_AUTH_TOKENS entry ${index + 1}: expected token:role[:name] (token 8+ chars, role viewer|operator|admin)`,
          );
        }
      }
    }
  }
  const simple = process.env.NF_API_TOKEN?.trim();
  if (simple) {
    if (simple.length < 8) {
      console.warn("[nexusforge] NF_API_TOKEN is shorter than 8 characters — ignored");
    } else if (!entries.some((entry) => entry.token === simple)) {
      entries.push({ token: simple, role: "admin", name: "api-token" });
    }
  }
  cachedEntries = entries;
  return entries;
}

export function authEnabled(): boolean {
  return loadTokenEntries().length > 0;
}

function tokenMatches(candidate: string, token: string): boolean {
  // Hash both sides so timingSafeEqual always sees equal-length buffers.
  const a = createHash("sha256").update(candidate).digest();
  const b = createHash("sha256").update(token).digest();
  return timingSafeEqual(a, b);
}

function findPrincipal(candidate: string): TokenEntry | undefined {
  let found: TokenEntry | undefined;
  // Compare against every entry so lookup time does not depend on position.
  for (const entry of loadTokenEntries()) {
    if (tokenMatches(candidate, entry.token) && !found) found = entry;
  }
  return found;
}

function requestPath(req: Request): string {
  return req.originalUrl.split("?")[0] ?? req.path;
}

function presentedToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (typeof header === "string") {
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (match?.[1]) return match[1].trim();
  }
  const apiKey = req.headers["x-api-key"];
  if (typeof apiKey === "string" && apiKey.trim()) return apiKey.trim();
  const path = requestPath(req);
  // Query-string tokens are only accepted where headers cannot be set reliably.
  if (path === "/api/events" || path === "/metrics") {
    const query = req.query.token ?? req.query.access_token;
    if (typeof query === "string" && query.trim()) return query.trim();
  }
  return undefined;
}

const PUBLIC_API_PATHS = new Set(["/api/health"]);

export function authenticate(req: Request, res: Response, next: NextFunction): void {
  res.locals.authEnabled = authEnabled();
  if (!authEnabled() || PUBLIC_API_PATHS.has(requestPath(req))) {
    res.locals.auth = { name: "local", role: "admin", open: true } satisfies Principal;
    next();
    return;
  }
  const candidate = presentedToken(req);
  const principal = candidate ? findPrincipal(candidate) : undefined;
  if (!principal) {
    res.setHeader("WWW-Authenticate", 'Bearer realm="NexusForge"');
    res.status(401).json({
      error: candidate
        ? "Invalid API token"
        : "Authentication required — send Authorization: Bearer <token> or X-API-Key: <token>",
    });
    return;
  }
  res.locals.auth = { name: principal.name, role: principal.role } satisfies Principal;
  next();
}

export function authorize(req: Request, res: Response, next: NextFunction): void {
  if (!authEnabled()) {
    next();
    return;
  }
  const principal = res.locals.auth as Principal | undefined;
  if (!principal) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    next();
    return;
  }
  if (principal.role === "viewer") {
    res.status(403).json({ error: `Forbidden: ${principal.name} has the read-only viewer role` });
    return;
  }
  if (principal.role === "operator" && requestPath(req) === "/api/settings") {
    res.status(403).json({ error: `Forbidden: ${principal.name} has the operator role — only admins can change control-plane settings` });
    return;
  }
  next();
}

/** Express middleware pair for protected mounts. */
export const authMiddleware = [authenticate, authorize] as const;

export function authInfoFor(res: Response): { enabled: boolean; role: Role | null; user: string | null } {
  const principal = res.locals.auth as Principal | undefined;
  return {
    enabled: Boolean(res.locals.authEnabled),
    role: principal?.role ?? null,
    user: principal?.open ? null : (principal?.name ?? null),
  };
}
