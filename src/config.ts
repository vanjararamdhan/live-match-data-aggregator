import 'dotenv/config';
import type { Provider } from './types';

function numberFromEnv(name: string, defaultValue: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return defaultValue;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer, got "${raw}"`);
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
