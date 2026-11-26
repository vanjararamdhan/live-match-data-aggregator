import { z } from 'zod';
import { PROVIDER_IDS } from './domain/types.js';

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
  }
  return result.data;
}
