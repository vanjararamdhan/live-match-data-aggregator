import 'dotenv/config';
import type { Provider } from './types';

<<<<<<< HEAD
function numberFromEnv(name: string, defaultValue: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return defaultValue;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer, got "${raw}"`);
=======
const flag = (fallback: 'true' | 'false') =>
  z
    .enum(['true', 'false'])
    .default(fallback)
    .transform((value) => value === 'true');

const integer = (fallback: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

const environmentSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DB_POOL_MAX: integer(10, 1, 100),
  HOST: z.string().default('0.0.0.0'),
  PORT: integer(3000, 0, 65_535),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'silent']).default('info'),
  DOCS_ENABLED: flag('true'),
  // Only enable behind a proxy you control: it makes the client IP, and so the
  // rate-limit bucket, come from a header the client could otherwise forge.
  TRUST_PROXY: flag('false'),
  RATE_LIMIT_PER_MINUTE: integer(600, 1, 1_000_000),
  MATCH_ID: z.string().min(1).max(200).default('match-1001'),
  MATCH_NAME: z.string().min(1).max(200).default('Demo T20 Match'),
  PROVIDER_A_MATCH_ID: z.string().min(1).max(200).default('a-match-1001'),
  PROVIDER_B_MATCH_ID: z.string().min(1).max(200).default('b-match-1001'),
  PRIMARY_PROVIDER: z.enum(PROVIDER_IDS).default('provider-a'),
  POLL_ENABLED: flag('true'),
  PROVIDER_B_BASE_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:4002'),
  POLL_INTERVAL_MS: integer(2_000, 50, 3_600_000),
  POLL_TIMEOUT_MS: integer(1_500, 50, 60_000),
});

export type Config = z.infer<typeof environmentSchema>;

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): Config {
  const result = environmentSchema.safeParse(environment);
  if (!result.success) {
    // Report variable names and reasons only, never values (they may hold secrets).
    const problems = result.error.issues.map(
      (issue) => `  ${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(`Invalid configuration:\n${problems.join('\n')}`);
>>>>>>> 40a693553fd53ee4205afb273fdf799575d9f121
  }
  return value;
}

function providerFromEnv(name: string, defaultValue: Provider): Provider {
  const value = process.env[name] || defaultValue;
  if (value !== 'provider-a' && value !== 'provider-b') {
    throw new Error(`${name} must be provider-a or provider-b, got "${value}"`);
  }
  return value;
}

export const config = {
  port: numberFromEnv('PORT', 3000),

  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: numberFromEnv('DB_PORT', 3306),
    user: process.env.DB_USER || 'aggregator',
    password: process.env.DB_PASSWORD || 'aggregator',
    database: process.env.DB_NAME || 'aggregator',
  },

  // The one match this service ingests. Changing PRIMARY_PROVIDER and restarting
  // switches which provider the read API shows.
  match: {
    id: process.env.MATCH_ID || 'match-1001',
    name: process.env.MATCH_NAME || 'India vs Australia, 1st T20',
    providerAMatchId: process.env.PROVIDER_A_MATCH_ID || 'a-match-1001',
    providerBMatchId: process.env.PROVIDER_B_MATCH_ID || 'b-match-1001',
    primaryProvider: providerFromEnv('PRIMARY_PROVIDER', 'provider-a'),
  },

  poller: {
    enabled: process.env.POLL_ENABLED !== 'false',
    baseUrl: process.env.PROVIDER_B_URL || 'http://localhost:4002',
    intervalMs: numberFromEnv('POLL_INTERVAL_MS', 2000),
    timeoutMs: numberFromEnv('POLL_TIMEOUT_MS', 1500),
  },
};
