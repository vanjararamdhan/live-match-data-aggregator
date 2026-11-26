# Live Match Data Aggregator

Ingests one live cricket match from two providers and serves it through one read API.

- **Provider A** pushes events to a webhook.
- **Provider B** is polled over HTTP every 2 seconds.
- Data is stored in **MySQL**, and the read API returns one score and one commentary list.

Both providers are mocked in this repo (`mocks/`), so nothing external is needed.

Stack: Node.js, TypeScript, Express 5, MySQL 8 (`mysql2`, no ORM), Zod for payload validation, Vitest + Supertest for tests.

Design decisions and trade-offs are in [DESIGN.md](DESIGN.md).

## Requirements

- Node.js 20 or newer
- Docker (only to run MySQL). A local MySQL 8 works too, see [Without Docker](#without-docker).

## Run it

```bash
npm install
npm run db:up          # starts MySQL in Docker and waits until it's ready
```

Then start each part in its own terminal:

```bash
# 1. Provider B mock on :4002. Moves to the next step of its timeline every 5s.
npm run mock:b

# 2. The aggregator on :3000. Creates the tables on start and begins polling provider B.
npm run dev

# 3. Provider A mock. Sends one scenario of webhook events, then exits.
npm run mock:a
```

Order doesn't matter much. If the aggregator starts before mock B, it logs poll errors and keeps retrying.

### Try the default match

By default the read API shows **provider A** (see [Provider precedence](DESIGN.md#provider-precedence)). After `npm run mock:a` finishes:

```bash
curl http://localhost:3000/matches/match-1001/score
```

```json
{
  "matchId": "match-1001",
  "status": "innings_break",
  "innings": 1,
  "runs": 11,
  "wickets": 1,
  "overs": "1.1",
  "provider": "provider-a",
  "providerTime": "2026-10-22T14:01:00.000Z",
  "updatedAt": "..."
}
```

```bash
curl http://localhost:3000/matches/match-1001/commentary
```

This returns balls `b1, b2, b3, b4` in sequence order, with `b2` at revision 2 ("out, review stays out").

To see provider B's data through the read API, start the aggregator with `PRIMARY_PROVIDER=provider-b`:

```bash
PRIMARY_PROVIDER=provider-b npm run dev
```

On Windows PowerShell: `$env:PRIMARY_PROVIDER="provider-b"; npm run dev`, or put it in a `.env` file (see `.env.example`).

### Push scenarios

`npm run mock:a` sends the `full` scenario. Others can be picked by name:

```bash
npm run mock:a -- --scenario=ordered
npm run mock:a -- --scenario=duplicate        # d2 sent twice
npm run mock:a -- --scenario=out-of-order     # b4 before b3, older snapshot arrives late
npm run mock:a -- --scenario=correction       # b2 corrected to revision 2
npm run mock:a -- --scenario=worked-example   # the six steps from the assignment
npm run mock:a -- --url=http://localhost:3000/webhooks/provider-a --delay=200
```

The deliveryIds are fixed, so running a scenario a second time gets `"duplicate"` for every event. To start over, run `npm run db:down -- -v && npm run db:up`.

### Provider B timeline

Mock B steps through a fixed timeline in [mocks/provider-b/app.ts](mocks/provider-b/app.ts):

| Step | What it returns                                          |
| ---- | -------------------------------------------------------- |
| 0    | first score and ball                                     |
| 1    | the same response again                                  |
| 2    | newer score and a new ball                               |
| 3    | stale: older snapshot `(10,1)` with a more recent `asOf` |
| 4    | HTTP 503                                                 |
| 5    | recovered, newer score, new ball                         |
| 6    | correction of ball `inn1-0.2` (revision 2)               |
| 7    | innings break                                            |

Set `MOCK_B_STEP_MS=0` to stop the automatic stepping, then control it by hand:

```bash
curl http://localhost:4002/control                # current step
curl -X POST http://localhost:4002/control/next
curl -X POST http://localhost:4002/control/step/4 # jump to the 503 step
curl -X POST http://localhost:4002/control/reset
```

## API

| Method | Path                      | Description                                              |
| ------ | ------------------------- | -------------------------------------------------------- |
| GET    | `/matches`                | All matches with status and score summary                |
| GET    | `/matches/:id`            | One match with status and score                          |
| GET    | `/matches/:id/score`      | Status, innings, runs, wickets, overs                    |
| GET    | `/matches/:id/commentary` | One entry per ball, newest revision, ordered by sequence |
| POST   | `/webhooks/provider-a`    | Provider A webhook                                       |
| GET    | `/health`                 | Liveness check                                           |

An unknown match id returns `404`. Before any data arrives, a match has status `scheduled`, `score: null`, and empty commentary.

```bash
curl http://localhost:3000/matches
curl http://localhost:3000/matches/match-1001
curl http://localhost:3000/matches/match-1001/score
curl http://localhost:3000/matches/match-1001/commentary

curl -X POST http://localhost:3000/webhooks/provider-a \
  -H 'content-type: application/json' \
  -d '{"provider":"provider-a","deliveryId":"manual-1","occurredAt":"2026-10-22T14:03:11.000Z","providerMatchId":"a-match-1001","snapshot":{"sequence":42,"revision":1,"status":"live","innings":1,"runs":98,"wickets":2,"overs":"12.4"}}'
```

[docs/api.http](docs/api.http) has the same requests for the VS Code REST Client extension.

### Webhook responses

| Status                      | Meaning                                                   | What the provider should do        |
| --------------------------- | --------------------------------------------------------- | ---------------------------------- |
| 200                         | `"processed"`: stored now. `"duplicate"`: already stored. | Nothing. Don't resend.             |
| 400                         | Payload is invalid                                        | Don't retry the same body          |
| 404                         | Unknown `providerMatchId`                                 | Don't retry                        |
| 5xx / timeout / no response | We may or may not have stored it                          | Retry with the **same** deliveryId |

A retry with the same `deliveryId` is always safe: it is either processed for the first time or answered `"duplicate"`. See [DESIGN.md](DESIGN.md#idempotency) for the crash case.

## Tests

The tests use a separate database, `aggregator_test`, which `npm run db:up` creates.

```bash
npm run db:up
npm test
```

| Required case                                  | Test                                                                  |
| ---------------------------------------------- | --------------------------------------------------------------------- |
| Ordered ingestion                              | `test/push.test.ts` › stores ordered events                           |
| Duplicate push delivery                        | `test/push.test.ts` › ignores a repeated deliveryId                   |
| Older snapshot after newer, late ball in order | `test/push.test.ts` › keeps the newer score when an older snapshot... |
| Commentary correction                          | `test/push.test.ts` › replaces commentary on a higher revision...     |
| Repeated identical polls                       | `test/poll.test.ts` › does not duplicate anything when...             |
| Stale poll                                     | `test/poll.test.ts` › ignores a stale response...                     |
| Provider error keeps last good state           | `test/poll.test.ts` › keeps the last good state when the provider...  |
| Restart against the same database              | `test/api.test.ts` › restart                                          |

Also covered: the full worked example step by step, score correction `(4,2)`, concurrent duplicate deliveries, concurrent snapshots and corrections, provider precedence, and validation errors.

Other commands:

```bash
npm run typecheck     # TypeScript, no output files
npm run build         # compile to dist/
npm start             # run the compiled build
npm run db:down       # stop MySQL (add -- -v to also delete its data)
```

## Configuration

All settings come from environment variables or a `.env` file. Every one has a default, listed in [.env.example](.env.example).

## Without Docker

With a local MySQL 8, create the databases and user once:

```sql
CREATE DATABASE aggregator;
CREATE DATABASE aggregator_test;
CREATE USER 'aggregator'@'%' IDENTIFIED BY 'aggregator';
GRANT ALL PRIVILEGES ON aggregator.* TO 'aggregator'@'%';
GRANT ALL PRIVILEGES ON aggregator_test.* TO 'aggregator'@'%';
```

Then skip `npm run db:up`, and set `DB_HOST` / `DB_PORT` in `.env` if they differ from `127.0.0.1:3306`.

## Project layout

```
src/
  index.ts             starts the server and the poller, handles shutdown
  app.ts               Express app: routes and error handling
  config.ts            environment variables
  db.ts                MySQL pool, tables, seed data, transaction helper
  types.ts             internal model shared by both providers
  validation.ts        Zod schemas for provider payloads
  poller.ts            polls provider B
  routes/
    webhooks.ts        POST /webhooks/provider-a
    matches.ts         GET /matches...
  services/
    ingest.ts          the write path: version rules and duplicate check
    matches.ts         the read queries
mocks/
  provider-a/          scenarios + script that POSTs them
  provider-b/          express server with a fixed timeline
test/
```
