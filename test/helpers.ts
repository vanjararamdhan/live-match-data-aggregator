import type { Express } from 'express';
import request from 'supertest';
import { config } from '../src/config';
import { getPool, setupDatabase } from '../src/db';
import type { PushEvent } from '../mocks/provider-a/scenarios';

export const MATCH_ID = 'match-1001';

// Empties the tables and re-seeds the match. Refuses to run against anything
// that isn't a test database.
export async function resetDatabase() {
  if (!config.db.database.endsWith('_test')) {
    throw new Error(`Tests must use a *_test database, got "${config.db.database}"`);
  }
  await setupDatabase();
  const db = getPool();
  await db.query('DELETE FROM deliveries');
  await db.query('DELETE FROM commentary');
  await db.query('DELETE FROM scores');
  await db.query("UPDATE matches SET primary_provider = 'provider-a'");
}

export async function setPrimaryProvider(provider: 'provider-a' | 'provider-b') {
  await getPool().query('UPDATE matches SET primary_provider = ? WHERE id = ?', [
    provider,
    MATCH_ID,
  ]);
}

export function push(app: Express, event: PushEvent) {
  return request(app).post('/webhooks/provider-a').send(event);
}

export async function pushAll(app: Express, events: PushEvent[]) {
  for (const event of events) {
    const res = await push(app, event);
    if (res.status !== 200)
      throw new Error(`${event.deliveryId} failed: ${res.status} ${res.text}`);
  }
}

export async function getScore(app: Express) {
  const res = await request(app).get(`/matches/${MATCH_ID}/score`);
  return res.body;
}

export async function getCommentary(app: Express) {
  const res = await request(app).get(`/matches/${MATCH_ID}/commentary`);
  return res.body.items as { ballId: string; revision: number; text: string; sequence: number }[];
}
