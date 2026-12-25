/**
 * AgentForge model integration.
 *
 * When NF_LLM_API_KEY is configured, AgentForge runs a genuine plan → execute →
 * observe → repair loop: the model writes a Python solution and a stdlib test
 * suite, the control plane runs both inside the workload's microVM, reads the
 * real exit code/output, and feeds failures back to the model for another
 * iteration (up to NF_LLM_MAX_ITERATIONS). Without a key, NexusForge uses the
 * clearly-labelled deterministic fallback plan so the rest of the platform
 * remains demoable offline. In sandbox mode the model call still happens
 * host-side, while guest command output is modeled by virtax/testing.
 *
 * Any OpenAI-compatible chat-completions endpoint works (OpenAI, Azure-style
 * gateways, OpenRouter, Groq, Ollama with /v1, vLLM, etc.).
 */

export interface AgentPlan {
  solution: string;
  tests: string;
  rationale?: string;
}

export interface AgentPlanInput {
  task: string;
  iteration: number;
  previous?: { solution: string; tests: string };
  failure?: string;
}

export interface AgentLlmConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  maxIterations: number;
}

export function agentLlmConfig(): AgentLlmConfig | null {
  const apiKey = process.env.NF_LLM_API_KEY?.trim();
  if (!apiKey) return null;
  const configured = Number(process.env.NF_LLM_BASE_URL?.trim() || "https://api.openai.com/v1");
  const baseUrl = Number.isFinite(configured) ? "https://api.openai.com/v1" : (process.env.NF_LLM_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/+$/, "");
  const timeoutRaw = Number(process.env.NF_LLM_TIMEOUT_MS ?? 60000);
  const iterationsRaw = Number(process.env.NF_LLM_MAX_ITERATIONS ?? 3);
  return {
    apiKey,
    baseUrl,
    model: process.env.NF_LLM_MODEL?.trim() || "gpt-4o-mini",
    timeoutMs: Number.isFinite(timeoutRaw) ? Math.min(Math.max(5000, Math.round(timeoutRaw)), 180000) : 60000,
    maxIterations: Number.isFinite(iterationsRaw) ? Math.min(Math.max(1, Math.round(iterationsRaw)), 5) : 3,
  };
}

export function agentLlmConfigured(): boolean {
  return agentLlmConfig() !== null;
}

const SYSTEM_PROMPT = [
  "You are AgentForge, a careful autonomous software engineer working inside a disposable Alpine Linux microVM.",
  "Solve the user's task in Python 3 using ONLY the Python standard library (no pip installs, no network access, no third-party packages).",
  "Return a single JSON object with exactly these string fields:",
  '  "solution": complete contents of solution.py — the module that solves the task, runnable with `python3 solution.py` if it has a CLI, with a clear docstring and no placeholders,',
  '  "tests": complete contents of test_solution.py — Python 3 stdlib unittest-free tests that import from solution and define top-level functions named test_* using plain `assert` statements; include edge cases and at least 4 test functions,',
  '  "rationale": one short paragraph describing your approach.',
  "Do not wrap the JSON in markdown. Escape newlines inside JSON strings.",
].join("\n");

function extractContent(payload: unknown): string {
  const choice = (payload as { choices?: { message?: { content?: unknown } }[] })?.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : typeof (part as { text?: unknown })?.text === "string" ? (part as { text: string }).text : ""))
      .join("");
  }
  return "";
}

function parsePlan(content: string): AgentPlan {
  const cleaned = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  const candidates = [cleaned];
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(cleaned.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as { solution?: unknown; tests?: unknown; rationale?: unknown };
      if (typeof parsed.solution === "string" && parsed.solution.trim().length > 20 && typeof parsed.tests === "string" && parsed.tests.trim().length > 20) {
        const tests = parsed.tests;
        if (!/def\s+test_/.test(tests)) {
          throw new Error("model returned tests without any test_* function");
        }
        if (!/assert/.test(tests)) {
          throw new Error("model returned tests without assertions");
        }
        return {
          solution: parsed.solution,
          tests,
          ...(typeof parsed.rationale === "string" && parsed.rationale.trim() ? { rationale: parsed.rationale.trim().slice(0, 600) } : {}),
        };
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("model returned")) throw error;
      // try the next candidate
    }
  }
  throw new Error("Model response was not valid AgentForge JSON ({solution, tests, rationale})");
}

export async function requestAgentPlan(input: AgentPlanInput, signal: AbortSignal): Promise<AgentPlan> {
  const config = agentLlmConfig();
  if (!config) throw new Error("NF_LLM_API_KEY is not configured");
  const userParts = [`Task:\n${input.task}`];
  if (input.previous && input.failure) {
    userParts.push(
      `Your previous attempt (iteration ${input.iteration - 1}) failed the in-guest tests.\n\nPrevious solution.py:\n\`\`\`python\n${input.previous.solution}\n\`\`\`\n\nPrevious test_solution.py:\n\`\`\`python\n${input.previous.tests}\n\`\`\`\n\nActual test output (exit non-zero):\n\`\`\`\n${input.failure.slice(-4000)}\n\`\`\`\n\nFix the solution (and tests only if they are wrong) and return the full updated JSON object.`,
    );
  }
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: userParts.join("\n\n") },
  ];

  async function call(useJsonMode: boolean): Promise<Response> {
    const timeout = AbortSignal.timeout(config!.timeoutMs);
    const combined = AbortSignal.any([signal, timeout]);
    return fetch(`${config!.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config!.apiKey}`,
      },
      body: JSON.stringify({
        model: config!.model,
        temperature: 0.2,
        messages,
        ...(useJsonMode ? { response_format: { type: "json_object" } } : {}),
      }),
      signal: combined,
    });
  }

  const jsonMode = process.env.NF_LLM_JSON_MODE !== "false";
  let response = await call(jsonMode);
  if (response.status === 400 && jsonMode) {
    // Some OpenAI-compatible servers reject response_format; retry without it.
    response = await call(false);
  }
  if (!response.ok) {
    const body = (await response.text().catch(() => "")).slice(0, 300);
    throw new Error(`LLM request failed (${response.status})${body ? `: ${body}` : ""}`);
  }
  const payload: unknown = await response.json();
  const content = extractContent(payload);
  if (!content.trim()) throw new Error("LLM returned an empty response");
  return parsePlan(content);
}
