import { registerAs, type ConfigType } from '@nestjs/config';

/** Every agent in the crew, in pipeline order. */
export const AGENT_IDS = [
  'triage',
  'security',
  'correctness',
  'performance',
  'maintainability',
  'verifier',
  'lead',
] as const;
export type AgentId = (typeof AGENT_IDS)[number];

export type CrewMode = 'live' | 'demo';

/** Used for every agent unless OPENROUTER_MODEL or a per-agent override says otherwise. */
export const DEFAULT_MODEL = 'anthropic/claude-opus-5.5';

type Env = Record<string, string | undefined>;

function text(env: Env, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

function positiveInt(env: Env, key: string, fallback: number): number {
  const raw = text(env, key);
  if (raw === undefined) return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${key} must be a positive integer, got "${raw}"`);
  }
  return value;
}

function nonNegativeNumber(env: Env, key: string, fallback: number): number {
  const raw = text(env, key);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${key} must be a number >= 0, got "${raw}"`);
  }
  return value;
}

/**
 * Reads the crew's settings from environment variables. Kept as a plain
 * function so tests can build a config without touching process.env.
 */
export function loadCrewConfig(env: Env = process.env) {
  const apiKey = text(env, 'OPENROUTER_API_KEY');
  const requested = (text(env, 'CREW_MODE') ?? 'auto').toLowerCase();
  if (!['auto', 'live', 'demo'].includes(requested)) {
    throw new Error(`CREW_MODE must be auto, live or demo, got "${requested}"`);
  }
  const mode: CrewMode =
    requested === 'auto' ? (apiKey ? 'live' : 'demo') : (requested as CrewMode);
  if (mode === 'live' && !apiKey) {
    throw new Error('CREW_MODE=live needs OPENROUTER_API_KEY to be set');
  }

  const defaultModel = text(env, 'OPENROUTER_MODEL') ?? DEFAULT_MODEL;
  const models = Object.fromEntries(
    AGENT_IDS.map((id) => [id, text(env, `OPENROUTER_MODEL_${id.toUpperCase()}`) ?? defaultModel]),
  ) as Record<AgentId, string>;

  return {
    mode,
    openRouter: {
      apiKey,
      baseUrl: text(env, 'OPENROUTER_BASE_URL') ?? 'https://openrouter.ai/api/v1',
      /** Sent as HTTP-Referer / X-OpenRouter-Title for OpenRouter app attribution. */
      appUrl: text(env, 'OPENROUTER_APP_URL') ?? 'https://github.com/pushpendramishra35/pr-crew',
      appTitle: text(env, 'OPENROUTER_APP_TITLE') ?? 'PR Crew',
      timeoutMs: positiveInt(env, 'OPENROUTER_TIMEOUT_MS', 180_000),
    },
    models,
    githubToken: text(env, 'GITHUB_TOKEN'),
    limits: {
      maxConcurrentRuns: positiveInt(env, 'CREW_MAX_CONCURRENT_RUNS', 2),
      maxDiffChars: positiveInt(env, 'CREW_MAX_DIFF_CHARS', 150_000),
      maxFiles: positiveInt(env, 'CREW_MAX_FILES', 60),
    },
    demo: {
      /** Multiplies the simulated model latency in demo mode. 0 = instant. */
      speed: nonNegativeNumber(env, 'CREW_DEMO_SPEED', 1),
    },
  };
}

export const crewConfig = registerAs('crew', () => loadCrewConfig());
export type CrewConfig = ConfigType<typeof crewConfig>;
