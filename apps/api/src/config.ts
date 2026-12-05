import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  HarnessDefaultsSchema,
  OllamaBaseUrlSchema,
  type HarnessDefaults,
} from '@graphgoblin/contracts';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0', 'yes', 'no'])
  .transform((v) => v === 'true' || v === '1' || v === 'yes');

const EnvSchema = z.object({
  GG_HOST: z.string().default('127.0.0.1'),
  GG_PORT: z.coerce.number().int().min(0).max(65535).default(4747),
  GG_DATA_DIR: z.string().optional(),
  GG_DB_URL: z.string().optional(),
  GG_REQUIRE_API_KEY: bool.default(false),
  GG_MASTER_KEY: z.string().optional(),
  GG_LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  GG_MAX_CONCURRENT_RUNS: z.coerce.number().int().min(1).max(64).default(4),
  GG_DEFAULTS: z.string().optional(),
  // Five minutes lets interactive work finish before offering a choice; expiry never kills.
  GG_SHUTDOWN_GRACE_MS: z.coerce.number().int().min(1).max(2_147_483_647).default(300_000),
  GG_TIMER_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(1000),
  GG_HOOK_RATE_LIMIT: z.coerce.number().int().min(1).max(100_000).default(60),
  GG_SWAGGER_UI: bool.default(true),
  GG_PUBLIC_URL: z.string().optional(),
  GG_CODEX_BINARY: z.string().optional(),
  GG_CLAUDE_BINARY: z.string().min(1).optional(),
  GG_OLLAMA_ENABLED: bool.default(true),
  GG_OLLAMA_URL: OllamaBaseUrlSchema.transform((value) => new URL(value).origin).prefault(
    'http://127.0.0.1:11434',
  ),
  /**
   * Directory of the built web app (apps/web/dist), served at /app/. Unset: the checkout's
   * `apps/web/dist` when it has been built (see `bundledWebDist`). Empty: no web app.
   */
  GG_WEB_DIST: z.string().optional(),
  GG_GOBLIN_DIST: z.string().optional(),
  GG_JEV_API_KEY: z.string().optional(),
});

export interface ApiConfig {
  /** Explicit non-secret input values, before build defaults and bundled roots. */
  configuredInputs: Readonly<Partial<Record<keyof Omit<ApiConfig, 'configuredInputs'>, unknown>>>;
  host: string;
  port: number;
  dataDir: string;
  dbUrl: string;
  requireApiKey: boolean;
  masterKey?: string;
  logLevel: z.infer<typeof EnvSchema>['GG_LOG_LEVEL'];
  maxConcurrentRuns: number;
  defaults: HarnessDefaults;
  timerPollMs: number;
  shutdownGraceMs: number;
  /** Webhook deliveries accepted per endpoint per minute. */
  hookRateLimitPerMinute: number;
  swaggerUi: boolean;
  publicUrl?: string;
  /** Path to a `codex` executable. Default: the CLI bundled with `@openai/codex-sdk`. */
  codexBinary?: string;
  /** Explicit owner-installed native Claude Code executable; never downloaded or substituted. */
  claudeBinary?: string;
  /** Initial fallback only; the saved gateway-wide Ollama connection takes precedence. */
  ollamaEnabled: boolean;
  ollamaUrl: string;
  /** Absolute path of the built web app to serve under /app/, if configured. */
  webDist?: string;
  /** Absolute path of the independent Goblin shell served under /goblin/. */
  goblinDist?: string;
  /** Seeds the local owner's Jev secret at startup only when it is absent. */
  jevApiKey?: { value: string; source: 'GG_JEV_API_KEY' | 'JEV_API_KEY' };
}

/** Keep provenance exhaustive when the supported environment contract grows; secrets stay out. */
const CONFIGURED_FIELDS = {
  GG_HOST: 'host',
  GG_PORT: 'port',
  GG_DATA_DIR: 'dataDir',
  GG_DB_URL: 'dbUrl',
  GG_REQUIRE_API_KEY: 'requireApiKey',
  GG_MASTER_KEY: 'secret',
  GG_LOG_LEVEL: 'logLevel',
  GG_MAX_CONCURRENT_RUNS: 'maxConcurrentRuns',
  GG_DEFAULTS: 'defaults',
  GG_SHUTDOWN_GRACE_MS: 'shutdownGraceMs',
  GG_TIMER_POLL_MS: 'timerPollMs',
  GG_HOOK_RATE_LIMIT: 'hookRateLimitPerMinute',
  GG_SWAGGER_UI: 'swaggerUi',
  GG_PUBLIC_URL: 'publicUrl',
  GG_CODEX_BINARY: 'codexBinary',
  GG_CLAUDE_BINARY: 'claudeBinary',
  GG_OLLAMA_ENABLED: 'ollamaEnabled',
  GG_OLLAMA_URL: 'ollamaUrl',
  GG_WEB_DIST: 'webDist',
  GG_GOBLIN_DIST: 'goblinDist',
  GG_JEV_API_KEY: 'secret',
} as const satisfies Record<
  keyof typeof EnvSchema.shape,
  keyof Omit<ApiConfig, 'configuredInputs'> | 'secret'
>;

export class ConfigurationUpgradeRequiredError extends Error {
  readonly code = 'CONFIGURATION_UPGRADE_REQUIRED';
  constructor() {
    super(
      'Replace GG_DEFAULT_MODEL/GG_DEFAULT_EFFORT with GG_DEFAULTS JSON using {byHarness:{codex:{model,effort}}}',
    );
    this.name = 'ConfigurationUpgradeRequiredError';
  }
}

/** The default data directory: `~/.graphgoblin`. */
export function defaultDataDir(): string {
  return join(homedir(), '.graphgoblin');
}

/**
 * The web app built next to this package in a checkout (`apps/web/dist`, found relative to this
 * module in both `src` and `dist`), when its `index.html` exists. `main` uses it as the default
 * for `GG_WEB_DIST`, so `pnpm start` serves the UI with no configuration.
 */
export function bundledWebDist(exists: (path: string) => boolean = existsSync): string | undefined {
  const dir = fileURLToPath(new URL('../../web/dist', import.meta.url));
  return exists(join(dir, 'index.html')) ? dir : undefined;
}

export function bundledGoblinDist(
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  const dir = fileURLToPath(new URL('../../web/dist-goblin', import.meta.url));
  return exists(join(dir, 'index.html')) ? dir : undefined;
}

export interface LoadConfigOptions {
  /** The web app directory to serve when `GG_WEB_DIST` is unset. */
  webDistFallback?: string | undefined;
  goblinDistFallback?: string | undefined;
}

/** Parse configuration from an environment map. Throws with a readable message on bad values. */
export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: LoadConfigOptions = {},
): ApiConfig {
  if (env.GG_DEFAULT_MODEL !== undefined || env.GG_DEFAULT_EFFORT !== undefined) {
    throw new ConfigurationUpgradeRequiredError();
  }
  const rawDefaults =
    env.GG_DEFAULTS === undefined
      ? { byHarness: { codex: { model: 'gpt-6-luna', effort: 'low' } } }
      : (JSON.parse(env.GG_DEFAULTS) as unknown);
  const defaults = HarnessDefaultsSchema.parse(rawDefaults);
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`invalid configuration: ${issues}`);
  }
  const e = parsed.data;
  const dataDir = resolve(e.GG_DATA_DIR || defaultDataDir());
  const webDist = e.GG_WEB_DIST ?? options.webDistFallback;
  const goblinDist = e.GG_GOBLIN_DIST ?? options.goblinDistFallback;
  const jevApiKey = e.GG_JEV_API_KEY ?? env.JEV_API_KEY;
  const jevApiKeySource = e.GG_JEV_API_KEY !== undefined ? 'GG_JEV_API_KEY' : 'JEV_API_KEY';
  return {
    configuredInputs: Object.fromEntries(
      Object.entries(CONFIGURED_FIELDS).flatMap(([name, field]) =>
        field !== 'secret' && env[name] !== undefined
          ? [[field, field === 'defaults' ? rawDefaults : env[name]]]
          : [],
      ),
    ),
    host: e.GG_HOST,
    port: e.GG_PORT,
    dataDir,
    // libsql percent-decodes a URL path and ends it at `?` or `#`, so the default store is the
    // platform's file URL for the data directory's file, which escapes `%`, `?`, `#`, spaces,
    // Unicode and, outside Windows, a backslash in a name. An explicit GG_DB_URL is used verbatim.
    dbUrl: e.GG_DB_URL ?? pathToFileURL(join(dataDir, 'graphgoblin.db')).href,
    requireApiKey: e.GG_REQUIRE_API_KEY,
    ...(e.GG_MASTER_KEY ? { masterKey: e.GG_MASTER_KEY } : {}),
    logLevel: e.GG_LOG_LEVEL,
    maxConcurrentRuns: e.GG_MAX_CONCURRENT_RUNS,
    defaults,
    timerPollMs: e.GG_TIMER_POLL_MS,
    shutdownGraceMs: e.GG_SHUTDOWN_GRACE_MS,
    hookRateLimitPerMinute: e.GG_HOOK_RATE_LIMIT,
    swaggerUi: e.GG_SWAGGER_UI,
    ...(e.GG_PUBLIC_URL !== undefined ? { publicUrl: e.GG_PUBLIC_URL } : {}),
    ...(e.GG_CODEX_BINARY ? { codexBinary: e.GG_CODEX_BINARY } : {}),
    ...(e.GG_CLAUDE_BINARY ? { claudeBinary: e.GG_CLAUDE_BINARY } : {}),
    ollamaEnabled: e.GG_OLLAMA_ENABLED,
    ollamaUrl: e.GG_OLLAMA_URL,
    ...(webDist ? { webDist: resolve(webDist) } : {}),
    ...(goblinDist ? { goblinDist: resolve(goblinDist) } : {}),
    ...(jevApiKey ? { jevApiKey: { value: jevApiKey, source: jevApiKeySource } } : {}),
  };
}
