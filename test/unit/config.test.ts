import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';

const valid = { DATABASE_URL: 'postgres://user@localhost:5432/db' };

describe('loadConfig', () => {
  it('applies documented defaults', () => {
    const config = loadConfig(valid);
    expect(config.PORT).toBe(3000);
    expect(config.PRIMARY_PROVIDER).toBe('provider-a');
    expect(config.POLL_ENABLED).toBe(true);
    expect(config.MATCH_ID).toBe('match-1001');
  });

  it('coerces and validates overrides', () => {
    const config = loadConfig({ ...valid, PORT: '8080', POLL_ENABLED: 'false' });
    expect(config.PORT).toBe(8080);
    expect(config.POLL_ENABLED).toBe(false);
  });

  it.each([
    ['DATABASE_URL missing', {}],
    ['DATABASE_URL not postgres', { DATABASE_URL: 'mysql://localhost/db' }],
    ['PORT out of range', { ...valid, PORT: '70000' }],
    ['PRIMARY_PROVIDER unknown', { ...valid, PRIMARY_PROVIDER: 'provider-c' }],
    ['POLL_INTERVAL_MS not a number', { ...valid, POLL_INTERVAL_MS: 'soon' }],
  ])('rejects %s', (_name, environment) => {
    expect(() => loadConfig(environment)).toThrow(/Invalid configuration/);
  });

  it('names the failing variable without printing its value', () => {
    expect(() => loadConfig({ DATABASE_URL: 'postgres://u:secret@h/db', PORT: 'x' })).toThrow(
      /PORT/,
    );
    expect(() => loadConfig({ DATABASE_URL: 'postgres://u:secret@h/db', PORT: 'x' })).not.toThrow(
      /secret/,
    );
  });
});
