# Live Match Data Aggregator

Ingests one live cricket match from two providers — a **push** provider that sends
webhooks and a **poll** provider that exposes HTTP endpoints — and serves one
consistent read API.

Providers retry, delay, repeat and reorder their deliveries, and sometimes correct a
fact they already sent. This service stores the right state regardless, using a
version rule per provider rather than arrival time.

- **Design decisions and trade-offs:** [DESIGN.md](DESIGN.md)
- **Node.js 22.12+ · TypeScript · Fastify · PostgreSQL · Vitest · Docker**

```
  Provider A (push)                         Provider B (poll)
  POST /webhooks/provider-a                 GET /provider/matches/:id/score
         │                                  GET /provider/matches/:id/commentary
         │                                            ▲
         ▼                                            │ every POLL_INTERVAL_MS
  ┌─────────────┐                           ┌─────────┴────────┐
  │  Validate   │                           │   Poller         │
  │  + claim    │  deliveryId ledger        │   (backoff on    │
  │  delivery   │                           │    failure)      │
  └──────┬──────┘                           └─────────┬────────┘
         └──────────────┬─────────────────────────────┘
                        ▼
              ┌───────────────────┐   One write path. Snapshots apply only
              │ IngestionService  │   if (sequence, revision) is strictly
              └─────────┬─────────┘   newer for that same provider; a ball
                        ▼             is replaced only on a higher revision.
              ┌───────────────────┐
              │    PostgreSQL     │   One row per (match, provider) score,
              │  conditional      │   one row per (match, provider, ballId).
              │  upserts          │
              └─────────┬─────────┘
                        ▼
              ┌───────────────────┐   Serves the configured primary provider,
              │    Read API       │   commentary ordered by sequence.
              └───────────────────┘
```

---

## Quick start

Requires Docker with the Compose plugin. Nothing else.

```bash
git clone https://github.com/vanjararamdhan/live-match-data-aggregator.git
cd live-match-data-aggregator

# 1. Start Postgres, the aggregator and the mock poll provider.
docker compose up --build -d --wait

# 2. Send the scripted push timeline (duplicates, reordering, a correction).
docker compose run --rm provider-a

# 3. Read the result.
curl -s localhost:3000/api/v1/matches/match-1001/score
curl -s localhost:3000/api/v1/matches/match-1001/commentary
```

The schema is created and the demo match is seeded on start, so there is no
migration step to run. Interactive API docs: <http://localhost:3000/docs>.

Stop everything, keeping the stored match:

```bash
docker compose down
```

Stop and delete the database volume as well:

```bash
docker compose down -v
```

### Verifying the behaviour by hand

```bash
# Replay the exact same push messages. Nothing changes: they are duplicates.
docker compose run --rm provider-a
curl -s localhost:3000/api/v1/matches/match-1001/score

# Restart the service. The stored match is still there.
docker compose restart aggregator
curl -s localhost:3000/api/v1/matches/match-1001/score

# Watch what each provider has sent, side by side.
curl -s localhost:3000/api/v1/matches/match-1001/providers
```

Other push scenarios are available with `PUSH_SCENARIO=ordered docker compose run
--rm provider-a` (`ordered`, `duplicate`, `out-of-order`, `delayed-snapshot`,
`correction`, `full`). Each occupies its own sequence band, listed in ascending
order above, so run them on a fresh database or in that order: a lower band sent
after a higher one is correctly ignored as stale, which is the system working, not
a broken mock.

The mock poll provider serves a fixed sequence of frames — including a stale
response and an HTTP 503. Drive it yourself for a reproducible run:

```bash
curl -s localhost:4002/control/state       # where it is now
curl -sX POST localhost:4002/control/next  # advance one frame
curl -sX POST localhost:4002/control/step/5  # jump to the error frame
curl -sX POST localhost:4002/control/reset
```

By default it also advances on its own every 5 seconds, so the stack shows an
evolving match without any prodding. Set `MOCK_B_AUTO_ADVANCE_MS=0` to stop that
and step through the frames by hand — the frame data itself is fixed either way.

---

## Running without Docker

Requires Node.js 22.12 or newer and a PostgreSQL 16+ server. The Docker image and CI
use Node.js 24.

```bash
npm ci
cp .env.example .env            # then set DATABASE_URL
createdb matches                # or any empty database

npm run mock:b &                # terminal 1: mock poll provider on :4002
npm run dev                     # terminal 2: the aggregator on :3000
npm run mock:a                  # terminal 3: send the push timeline
```

| Script                            | What it does                                     |
| --------------------------------- | ------------------------------------------------ |
| `npm run dev`                     | Start the aggregator with reload on change       |
| `npm run build` / `npm start`     | Compile to `dist/`, then run the compiled output |
| `npm run mock:a`                  | Send a push scenario (`-- --scenario=ordered`)   |
| `npm run mock:b`                  | Serve the mock poll provider                     |
| `npm test`                        | Run every test                                   |
| `npm run test:coverage`           | Run tests with a coverage report                 |
| `npm run lint` / `npm run format` | ESLint / Prettier                                |
| `npm run typecheck`               | Type-check without emitting                      |
| `npm run verify`                  | Everything CI runs, in one command               |

Configuration is read from the environment and validated at start; the service
refuses to start on a bad value. Every variable is documented in
[`.env.example`](.env.example). The ones worth knowing:

| Variable                                      | Default                         | Meaning                                    |
| --------------------------------------------- | ------------------------------- | ------------------------------------------ |
| `DATABASE_URL`                                | —                               | PostgreSQL connection string (required)    |
| `PRIMARY_PROVIDER`                            | `provider-a`                    | Whose data the read API serves             |
| `MATCH_ID`                                    | `match-1001`                    | The id clients use                         |
| `PROVIDER_A_MATCH_ID` / `PROVIDER_B_MATCH_ID` | `a-match-1001` / `b-match-1001` | Provider ids mapped to it                  |
| `POLL_INTERVAL_MS`                            | `2000`                          | How often Provider B is polled             |
| `POLL_ENABLED`                                | `true`                          | Set `false` to ingest push only            |
| `DOCS_ENABLED`                                | `true`                          | Swagger UI at `/docs`; `false` disables it |
| `TRUST_PROXY`                                 | `false`                         | Enable only behind a proxy you control     |

---

## Tests

```bash
npm test                  # all tests
npm run test:unit         # unit tests only; no database needed
npm run test:coverage     # with coverage thresholds
```

Integration and end-to-end tests need PostgreSQL. The main stack keeps it inside the
Compose network, so bring it up with the development overlay, which publishes the port:

```bash
docker compose -f compose.yaml -f compose.dev.yaml up -d --wait
TEST_DATABASE_URL=postgres://aggregator:aggregator@localhost:5432/matches npm test
```

With a PostgreSQL already listening on `localhost:5432`, `npm test` works with no
variable set.

Each test file creates and drops its own database, so runs never collide and
nothing is left behind.

**The assignment's required scenarios, and where each is covered**

| Scenario                                                            | Test                                                                   |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Ordered ingestion                                                   | `integration/ingestion.test.ts` → "ordered ingestion"                  |
| Duplicate push delivery                                             | → "duplicate push delivery" (same payload, reused id, and a true race) |
| Older snapshot after a newer one, late ball still in sequence order | → "snapshot and revision rules"                                        |
| Commentary correction                                               | → "commentary corrections"                                             |
| Repeated identical polls                                            | → "polling"                                                            |
| Stale poll                                                          | → "polling" (old tuple, recent timestamp)                              |
| Provider error leaves the last good state                           | `e2e/providers.test.ts` → "leaves the last good state in place"        |
| Restart against the same database                                   | `integration/ingestion.test.ts` → "durability"                         |

Beyond those: concurrent writes, corrections racing each other, an unreachable
provider, a response for the wrong match, malformed payloads, pagination,
unknown match ids, and determinism (the same scenario twice gives the same state).

---

## API

Base path `/api/v1`. Every response is `{ "data": ... }`, and every error is
`{ "error": { "code", "message", "requestId" } }`.

### Reads

```bash
# All matches, with a summary score.
curl -s localhost:3000/api/v1/matches

# One match.
curl -s localhost:3000/api/v1/matches/match-1001

# Current status and score.
curl -s localhost:3000/api/v1/matches/match-1001/score

# Ball-by-ball commentary, in commentary sequence order.
curl -s 'localhost:3000/api/v1/matches/match-1001/commentary?limit=50'

# What each provider has sent, and how polling is going.
curl -s localhost:3000/api/v1/matches/match-1001/providers
```

`GET /matches` takes `status`, `sort`, `order`, `limit` and `offset`.
`GET /matches/:id/commentary` takes `limit`, `order` and `cursor`; when more rows
remain, `meta.nextCursor` holds the cursor for the next page.

An unknown match id returns `404 MATCH_NOT_FOUND`. Commentary is an empty list
before any ball is stored. Score fields are `null` until the primary provider
sends its first snapshot — the match is then reported as `scheduled`.

`GET /health/live` and `GET /health/ready` are outside `/api/v1`. Readiness checks
the database only: a provider outage does not make the service unready, because it
still serves everything it has stored.

### Ingestion

```bash
curl -sX POST localhost:3000/api/v1/webhooks/provider-a \
  -H 'content-type: application/json' \
  -d '{
    "provider": "provider-a",
    "deliveryId": "d-1042",
    "occurredAt": "2026-10-22T14:03:11.000Z",
    "providerMatchId": "a-match-1001",
    "snapshot": {
      "sequence": 42, "revision": 1, "status": "live",
      "innings": 1, "runs": 98, "wickets": 2, "overs": "12.4"
    },
    "commentary": {
      "ballId": "inn1-12.4", "sequence": 42, "revision": 1,
      "innings": 1, "over": 12, "ball": 4,
      "text": "Full and straight, driven to long-on for four."
    }
  }'
```

Either `snapshot` or `commentary` may be omitted, but not both.

**What the webhook response means.** `200` means the message is durably stored and
must not be resent: the data and the delivery-id record were committed in one
transaction. The body reports what happened — `status` is `processed` or
`duplicate`, and `score` is `applied` (stored) or `stale` (an older or equal
version, correctly ignored). A `4xx` means the message is malformed or the match id
is unknown; resending it unchanged will not help. On `5xx`, a timeout, or no
response at all, the provider should resend with the **same** `deliveryId` — if the
process died after committing but before replying, the retry is recognised as a
duplicate and changes nothing. See [DESIGN.md](DESIGN.md#failure-recovery) for the
crash window in detail.

---

## Project structure

```
src/
  domain/         Internal model and the commentary-batch rule
  schemas/        Zod schemas: provider payloads in, API responses out
  db/             Pool, transactions, migrations, seed
  repositories/   SQL: the conditional upserts and the read queries
  services/       IngestionService — the single write path
  providers/      Provider B poller and its HTTP client
  http/           Fastify routes, error handling, cursors
mocks/
  provider-a/     Push generator: scripted scenarios + a retrying sender
  provider-b/     Poll provider: a fixed frame timeline with control endpoints
test/
  unit/           Pure logic; no I/O
  integration/    Ingestion rules against a real database
  e2e/            The HTTP API and both mocks end to end
```

### How a message becomes a response

1. **Validate.** The payload is parsed by a Zod schema; anything malformed is a
   `400` and never reaches the database.
2. **Resolve.** The provider's match id is mapped to the client-facing match id.
3. **Claim** (push only). The `(provider, deliveryId)` row is inserted. If it was
   already there, the message is a duplicate and nothing else runs.
4. **Apply.** Conditional upserts store the snapshot only if its
   `(sequence, revision)` is strictly newer, and each ball only if its revision is
   higher. All of it commits in one transaction.
5. **Read.** The API serves the stored rows of the configured primary provider,
   ordered by commentary sequence.

---

## Known limitations

- **One primary provider, chosen by configuration.** There is no automatic failover:
  during a Provider A outage, clients keep seeing the last good Provider A state.
  The alternative is discussed in [DESIGN.md](DESIGN.md#provider-precedence).
- **Polling is single-instance.** Two aggregator instances would both poll and both
  write. The writes stay correct — the version rules make them idempotent — but the
  work is duplicated. Leader election or a queue is the fix.
- **No authentication.** The webhook accepts any well-formed payload. In production
  it would verify a provider signature.
- **No cache layer.** Every read goes to PostgreSQL; see
  [DESIGN.md](DESIGN.md#caching) for when that stops being enough.
- **The delivery ledger grows without bound.** `push_deliveries` keeps one row per
  message with no retention policy; see [DESIGN.md](DESIGN.md#what-i-would-change-for-hundreds-of-matches).
- **One sport, one match shape.** Scores are stored as the provider states them;
  nothing is derived from commentary.

## Roadmap

1. Verify webhook signatures and add per-provider rate limits.
2. Leader election for the poller, so several instances can run safely.
3. A short-lived read cache invalidated on write, once read traffic warrants it.
4. Automatic failover between providers, with the staleness rule in DESIGN.md.
5. Metrics and tracing: ingestion lag, stale-snapshot rate, poll failure rate.

## License

MIT — see [LICENSE](LICENSE).
