# Design

## Overview

```
Provider A ── POST /webhooks/provider-a ──┐
                                          ├──> services/ingest.ts ──> MySQL ──> services/matches.ts ──> GET /matches/...
Provider B <── poller.ts (every 2s) ──────┘     (only writer)                   (only reader)
```

Both providers' payloads are validated (`validation.ts`) and converted into one internal shape, `ProviderUpdate` (`types.ts`): an optional snapshot plus a list of balls. Everything after that point is shared. The version rules live in one file, `services/ingest.ts`.

## Database choice

**MySQL 8.** The assignment doesn't name a database. What this problem needs is:

- transactions, so the delivery record and the data are saved together,
- row locks, so two updates for the same match can't overwrite each other,
- durable storage that survives a restart.

Any relational database does that. MySQL with InnoDB covers all three and is what I'd expect most teams to already run. A document store or Redis would make the "compare then write" rule harder to get right, not easier.

No ORM: the important logic is a handful of SQL statements, and I want them visible.

## Data model

| Table              | Key                             | Holds                                                    |
| ------------------ | ------------------------------- | -------------------------------------------------------- |
| `matches`          | `id`                            | Our match id, name, and its primary provider             |
| `provider_matches` | `(provider, provider_match_id)` | `a-match-1001` / `b-match-1001` → `match-1001`           |
| `scores`           | `(match_id, provider)`          | Latest snapshot per provider, with its sequence/revision |
| `commentary`       | `(match_id, provider, ball_id)` | Latest revision of each ball, per provider               |
| `deliveries`       | `(provider, delivery_id)`       | Every push deliveryId already processed                  |

Notes:

- `provider` is part of every key. Provider A's sequence 42 and provider B's sequence 15 sit in different rows and are never compared.
- Only the latest snapshot and the latest revision of each ball are kept. That's all the read API needs. Correction history isn't stored (see [Limits](#limits)).
- `overs` is a `VARCHAR`, stored and returned exactly as sent. `over`/`ball` are stored as given and never checked against it.
- The match and the id mapping are seeded from config on every start (`setupDatabase()` in `db.ts`).

## The two rules

<<<<<<< HEAD
In `services/ingest.ts`:
=======
`ball_id` uses the `C` collation so ordering is byte-wise and stable rather than
locale-dependent. The batch write orders by the same collation in SQL, which is
what actually fixes the lock order; the application also sorts the batch, which
keeps its own output deterministic. (The two orderings agree for ids like these,
though not in general: JavaScript compares UTF-16 code units and `C` compares
UTF-8 bytes, which differ for astral characters.)
>>>>>>> 40a693553fd53ee4205afb273fdf799575d9f121

1. **Snapshot:** save it only if `(sequence, revision)` is strictly newer than the stored one for the same provider. `isNewer()` compares sequence first, then revision. `(4,1)` after `(4,1)` is ignored; `(4,2)` is a correction and is applied.
2. **Ball:** insert it if we don't have that `ballId`. Replace it only if its `revision` is higher than the stored one. Equal or lower is ignored.

<<<<<<< HEAD
`occurredAt` and `asOf` are stored and returned, but never used to decide which data wins. A stale response can carry a recent timestamp (mock B step 3 does exactly that).
=======
**Push** is deduplicated by `(provider, deliveryId)`. The claim and the data commit
in one transaction, so there is no window where a message counts as processed but
its data is missing.

A concurrent retry is handled by the database, not by a check-then-act in Node: two
transactions inserting the same key block on each other, and the loser sees the
conflict. Exactly one caller is told `processed`; the others get `duplicate`.

A reused `deliveryId` carrying _different_ content is ignored and logged as a
warning — the response is still `200 duplicate`, because that id was already
accounted for. A delivery id identifies a message; if a provider reuses one for new data,
that is a provider bug, and silently applying it would make the system's behaviour
depend on arrival order.

**Poll** needs no ledger. A poll response has no message id, and polling the same
body twice is normal operation — the version rules alone make it a no-op. This is
the main difference between the two paths, and the reason `ingestPoll` is a separate
method rather than a push with a synthesised id.
>>>>>>> 40a693553fd53ee4205afb273fdf799575d9f121

## Concurrency

Every write runs in a transaction that starts by locking the match row:

```sql
SELECT id FROM matches WHERE id = ? FOR UPDATE
```

So all writes for one match, whether push or poll, run one at a time. Inside that lock the code reads the stored version, compares it in TypeScript, and writes. Normally read-then-write is a race, but here nothing else can write that match until we commit.

One MySQL detail matters here. The default isolation level, `REPEATABLE READ`, can take the read snapshot _before_ the lock is granted. A transaction that waited for the lock would then read the score as it was before the previous writer committed, and could overwrite a newer score. `withTransaction()` sets `READ COMMITTED`, so every read after the lock sees the latest committed data. Tests in `push.test.ts` fire 10 concurrent requests (same deliveryId; snapshots in shuffled order; racing corrections) and check the result.

Why one lock per match instead of something finer: it's the simplest rule that is obviously correct, and with one match the extra waiting doesn't matter. Each transaction takes only that one lock first, so there's no lock ordering to get wrong and no deadlocks. With many matches, writes to different matches still run in parallel.

## Idempotency

**Push:** `deliveries` has a row for every deliveryId we have processed. Inside the match lock we check for the id. If it's there, we answer `"duplicate"` and change nothing. If not, we insert it **in the same transaction** as the score and commentary writes.

**Poll:** there is no message id. A repeated poll response is harmless because of the version rules: an unchanged snapshot isn't newer, and an unchanged ball doesn't have a higher revision. An identical poll does zero writes.

A correction is a new deliveryId, so the deliveryId check doesn't block it; the revision rule decides.

## Push path vs poll path

|               | Push (A)                         | Poll (B)                                 |
| ------------- | -------------------------------- | ---------------------------------------- |
| Who starts it | The provider calls us            | We call the provider on a timer          |
| Duplicates    | deliveryId table + version rules | Version rules only                       |
| Payload       | One snapshot and/or one ball     | Full snapshot, full ball list every time |
| When it fails | The provider retries             | We log it and try again next interval    |

Both end in the same `applyUpdate()` function.

The poller fetches score and commentary separately, so if one endpoint fails, the other still updates. The next poll is scheduled only after the current one finishes, so a slow provider can't pile up requests.

## Provider precedence

**A configured primary provider** per match (`PRIMARY_PROVIDER`, default `provider-a`). Both providers' data is always stored. The read queries join only the primary provider's rows (`services/matches.ts`), so the API never mixes a score from one provider with commentary from the other.

I didn't use "most recent wins". Sequence numbers can't be compared across providers, and provider clocks aren't reliable. The score could jump back and forth between providers as their delays change.

If the primary provider goes down, the API keeps serving its last good data. **Automatic failover is not implemented.** How I'd do it: if the primary has had no successful update for N seconds, serve the secondary; stay switched for a cooldown period so it doesn't flap; switch back once the primary is updating again; and show clients which provider they're seeing (the `/score` response already has a `provider` field).

## Failure recovery

**Webhook contract.** `200` means the event is stored (`processed`) or was stored before (`duplicate`): don't resend. `400`/`404` mean the request is wrong: don't retry. A `5xx`, a timeout, or no response means we might or might not have it: retry with the **same deliveryId**.

**Crash during a push.** Before commit: the transaction rolls back, nothing is saved, and the provider's retry is processed normally. After commit but before the `200` reaches the provider: the provider sees a timeout and retries; the deliveryId is already committed, so the retry gets `"duplicate"` and nothing changes. This only works because the deliveryId row and the data commit together. If they were written separately, a crash between them would either lose the event or apply it twice.

**Provider B errors.** A 503, a timeout, a refused connection, invalid JSON, or a response for the wrong match: the poller logs a warning, writes nothing, and tries again on the next interval. Clients keep getting the last good data.

**Database down.** Writes fail with `500`, and provider A retries. Reads fail with `500` until it's back.

**Restart.** Everything is in MySQL. On start, `setupDatabase()` creates tables only if missing and upserts the seed match. The score, status, commentary, and the list of processed deliveryIds all survive. `SIGINT`/`SIGTERM` stop the poller (waiting for an in-progress write), stop accepting requests, then close the pool.

## Caching

None. With one match, every read is one indexed query by primary key (score) or by `(match_id, provider, sequence)` (commentary). A cache would add an invalidation problem without a measurable benefit. For heavy traffic see below.

## First bottleneck

The **commentary poll**. Provider B returns the full ball list every time, and each poll loads all stored revisions for that match to compare. That's fine for one T20 innings (~120 balls) but grows with the match and with the number of matches. Next is the read side: every request is a database query.

## Hundreds of live matches and heavy reads

<<<<<<< HEAD
- **Reads:** cache each match's score and commentary response (Redis, or an in-process cache with a short TTL) and refresh it when a write changes that match. Put a CDN in front with a 1–2 second `max-age`. For live clients, push updates (SSE/WebSockets) instead of having thousands poll us. Use MySQL read replicas.
- **Commentary polling:** use the provider's cursor (or ask for one) and fetch only new balls.
- **Polling many matches:** one timer per match doesn't scale. Use a small worker pool fed by a schedule table, with each match claimed by one worker (`SELECT ... FOR UPDATE SKIP LOCKED` or a lease), so multiple instances don't poll the same match.
- **Webhook load:** acknowledge fast by writing the raw event to a queue (or an inbox table), then apply it in workers. The per-match lock already makes that safe.
- **Housekeeping:** expire old rows in `deliveries`, and partition or archive finished matches.
=======
The thing to avoid is caching at the HTTP edge with a TTL long enough to outlive a
correction — a cached wrong score that cannot be invalidated is the failure mode
that actually hurts.

## The first bottleneck

**Write contention on a single match row.** Every snapshot for a match updates the
same row in `provider_scores`, so all of that match's writes serialise on one row
lock. During a tense final over, with both providers pushing hard, this is where
latency appears first — and it is per match, so it does not improve by adding CPU.

It is not a problem at the scale this assignment specifies: one match, a handful of
updates per second, each holding the lock for well under a millisecond.

The signal to watch is lock wait time on `provider_scores`, not CPU or connections.
The first fix is to serialise each match's ingestion through a queue partitioned by
match id, so the database sees one writer per match and the lock is never contested.
That also removes duplicate work between instances.

The second bottleneck, further out, is read fan-out — but that is cache-shaped work,
not database work.

## What I would change for hundreds of matches

For hundreds of concurrent matches and heavy read traffic, the shape changes in four
places:

1. **Separate ingestion from serving.** Webhooks write to a partitioned log (Kafka,
   partitioned by match id) and return immediately; consumers apply the version
   rules. Per-partition ordering means one consumer per match, so the row lock is
   never contested, and a slow database stops rejecting provider deliveries.
2. **Distribute polling.** Leader election or a partitioned work assignment, so each
   match is polled by exactly one instance. Today every instance would poll every
   match: correct, but N times the work and N times the provider's rate limit.
3. **Cache the read path**, in the order above. Reads scale horizontally once they
   are not hitting Postgres per request; a live match is a read-heavy workload with
   a tiny working set, which is the ideal case for caching.
4. **Partition storage by match**, and move commentary to an append-friendly store
   once it is the volume driver. Commentary is written once, corrected rarely and
   read constantly — one partition per match keeps each one small.

**The delivery ledger needs a retention policy.** `push_deliveries` currently grows
one row per message, forever. It is only consulted to recognise a retry, so rows
older than the provider's retry window — hours, not days — carry no information.
At scale I would partition it by day and drop old partitions, or prune on
`received_at` with an index to support it. The rule to respect is that pruning is
safe only beyond the retry horizon: prune inside it and a late retry would be
applied a second time.

What I would **not** change: the version rules. They are the correctness core, they
are already per-provider and per-ball, and they hold identically whether one process
or fifty are writing.
>>>>>>> 40a693553fd53ee4205afb273fdf799575d9f121

## Limits

- **Single process.** Correctness does not depend on it, since the locking is in the database, so two aggregators would still store the right data. But each would run its own poller and poll provider B twice.
- **No correction history.** Only the latest revision of each ball and the latest snapshot are kept.
- **Same deliveryId with a different body** is treated as a duplicate and ignored. A provider shouldn't do this; I'd log it if I stored a payload hash.
- **No backoff.** The poller retries at a fixed interval. A real provider integration should back off on repeated failures.
- **`deliveries` grows forever.** Fine for one match, needs expiry in production.

## Assumptions

1. Sequence and revision are only compared within one provider and one match.
2. A missing commentary sequence is normal. The score is served immediately; a late ball is inserted in its sequence position when it arrives.
3. A correction keeps the ball's `ballId` and its original `sequence`. If a provider sent a correction with a new sequence, the ball would move to that position.
4. A match with no snapshot from the primary provider is shown as `scheduled`, with null score fields.
5. `deliveryId` is unique per provider (not just per match).
