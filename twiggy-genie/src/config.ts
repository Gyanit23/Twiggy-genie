import { fileURLToPath } from "node:url";

export interface Config {
  port: number;
  dbPath: string;
  dataDir: string;
  /** Seconds an order stays in each status before the simulator moves it on. */
  simStepSeconds: number;
  confirmationTtlSeconds: number;
  highValueThreshold: number;
  enforceOpenHours: boolean;
  evalTokenEnabled: boolean;
  publicUrl: string;
  llm: { apiKey: string; baseUrl: string; model: string; priceInPerM: number; priceOutPerM: number };
  /** Clock. Overridable so tests and evals do not depend on the time of day. */
  now: () => number;
}

function clock(fixed: string | undefined): () => number {
  if (!fixed) return () => Date.now();
  const base = Date.parse(fixed);
  if (Number.isNaN(base)) throw new Error(`TWIGGY_NOW is not a valid date: ${fixed}`);
  const started = Date.now();
  return () => base + (Date.now() - started);
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const env = process.env;
  const port = Number(env.PORT ?? 3000);
  return {
    port,
    dbPath: env.DB_PATH ?? "twiggy.db",
    dataDir: env.DATA_DIR ?? fileURLToPath(new URL("../data/", import.meta.url)),
    simStepSeconds: Number(env.SIM_STEP_SECONDS ?? 20),
    confirmationTtlSeconds: Number(env.CONFIRMATION_TTL_SECONDS ?? 600),
    highValueThreshold: 2000,
    enforceOpenHours: env.ENFORCE_OPEN_HOURS === "true",
    evalTokenEnabled: env.EVAL_TOKEN_ENABLED !== "false",
    publicUrl: env.PUBLIC_URL ?? "",
    llm: {
      apiKey: env.LLM_API_KEY ?? "",
      baseUrl: (env.LLM_BASE_URL ?? "https://api.groq.com/openai/v1").replace(/\/$/, ""),
      model: env.LLM_MODEL ?? "openai/gpt-oss-120b",
      priceInPerM: Number(env.LLM_PRICE_IN_PER_M ?? 0),
      priceOutPerM: Number(env.LLM_PRICE_OUT_PER_M ?? 0),
    },
    now: clock(env.TWIGGY_NOW),
    ...overrides,
  };
}
