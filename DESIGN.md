# Design

How the aggregator stores live match data correctly when providers retry, delay,
repeat, reorder and correct their deliveries — and where its limits are.

## The problem in one line

Arrival time tells you nothing. A message that arrives later may describe an
earlier moment, so the only safe ordering is the version each provider puts on its
own data.

Two rules follow, and everything else is built around them:

- **A score snapshot** is applied only when its `(sequence, revision)` is strictly
  greater than the stored tuple **for the same provider**.
- **A commentary item** replaces the stored ball only when its `revision` is
  greater, keyed by `ballId`.

Both are evaluated inside the database, as a condition on the write itself, rather
than in application code. A read-then-write in Node would be a race: two messages
could both read the old row and both decide to write.

## Database choice

**PostgreSQL.** The correctness rules are conditional updates on a single row, and
`INSERT ... ON CONFLICT DO UPDATE ... WHERE` performs exactly that atomically: it
takes a row lock, re-reads the committed version, and applies the write only if the
condition still holds. The score and the delivery-id record must also commit
together or not at all, which needs a real transaction.

Neither requirement is exotic — MySQL or SQLite could serve this assignment, and
FanCode's own stack uses MySQL and Cassandra. PostgreSQL was chosen for the precise
`ON CONFLICT ... WHERE` form, native tuple comparison (`(a, b) > (c, d)`), and
`unnest` for writing a batch of balls in one statement.

No ORM. The whole data layer is about five SQL statements, and the conditional
upserts are the heart of the design: writing them directly keeps them readable and
avoids an abstraction that would hide exactly what matters.

## Data model

Five tables, in `src/db/migrations.ts`:

| Table                 | Holds                                       | Key                             |
| --------------------- | ------------------------------------------- | ------------------------------- |
| `matches`             | Client-facing match, name, primary provider | `id`                            |
| `provider_matches`    | Each provider's id for that match           | `(provider, provider_match_id)` |
| `provider_scores`     | Newest snapshot **per match per provider**  | `(match_id, provider)`          |
| `provider_commentary` | Newest revision **per logical ball**        | `(match_id, provider, ball_id)` |
| `push_deliveries`     | Processed `deliveryId`s                     | `(provider, delivery_id)`       |

Four properties come straight from the key design:

- **Per-provider rows.** `provider_scores` is keyed by provider, so Provider A's
  sequence 42 and Provider B's sequence 15 can never be compared. The schema makes
  the mistake unexpressible rather than relying on a code review to catch it.
- **One row per ball.** `ballId` is in the primary key, so a correction updates in
  place. Duplicate commentary cannot accumulate even if a provider resends its full
  list on every poll — which Provider B does.
- **Current state, not an event log.** Reads need the current value, and the version
  rules make history unnecessary for correctness. An append-only log would be the
  better choice if corrections had to be auditable; see
  [What I would change](#what-i-would-change-for-hundreds-of-matches).
- **Opaque provider values.** `overs` is stored as the provider's string (`"12.4"`),
  and `over` / `ball` are descriptive integers with no constraint tying them to it.
  Nothing is computed from commentary.

`ball_id` uses the `C` collation so ordering is byte-wise and stable rather than
locale-dependent. The batch write orders by the same collation in SQL, which is
what actually fixes the lock order; the application also sorts the batch, which
keeps its own output deterministic. (The two orderings agree for ids like these,
though not in general: JavaScript compares UTF-16 code units and `C` compares
UTF-8 bytes, which differ for astral characters.)

## Idempotency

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

## Concurrency

Correctness does not depend on running a single process:

- Each conditional upsert is atomic. Whatever order concurrent writes land in, the
  stored row ends up as the newest version. A test fires nine snapshots
  concurrently in shuffled order and asserts the highest wins; another races four
  revisions of one ball.
- Writers lock rows in a fixed order — score first, then commentary sorted by
  `ballId` — so two batches touching the same balls cannot deadlock.
- A batch is reduced to one entry per ball before writing (`latestPerBall`), because
  a single `INSERT ... ON CONFLICT` cannot update the same row twice.
- `READ COMMITTED` is sufficient. `ON CONFLICT DO UPDATE` re-reads the newest
  committed row under lock, so the comparison is never made against a stale value.
  `SERIALIZABLE` would add retry handling for no gain here.

What _is_ single-instance is the **poller** (see [Limits](#limits)).

## Push path versus poll path

|                     | Push (Provider A)            | Poll (Provider B)                |
| ------------------- | ---------------------------- | -------------------------------- |
| Trigger             | Provider calls us            | We call the provider on a timer  |
| Deduplication       | `deliveryId` ledger          | Version rules only               |
| Failure shows up as | A retry from the provider    | A failed request on our side     |
| Back pressure       | The provider's retry policy  | Our interval and backoff         |
| Shape               | One snapshot and/or one ball | Full snapshot and full ball list |

Both converge on one internal `ProviderUpdate` and one `IngestionService`, so the
version rules exist in exactly one place. Only the arrival mechanics differ.

Polling fetches score and commentary independently and ingests each on its own, so
a failing commentary endpoint does not block a score update. Cycles never overlap:
the next request is scheduled after the previous one finishes, so a slow provider
cannot pile up requests. Repeated failures back off exponentially from the interval
to a 30 second ceiling, and recovery resets it.

## Provider precedence

**A configured primary provider** (`PRIMARY_PROVIDER`, default `provider-a`). Both
providers' data is stored in full; reads serve the primary's rows. The rule lives in
one SQL join (`src/repositories/match-repository.ts`), so there is no path by which
a read could mix the two.

It is deterministic, explainable to anyone looking at a wrong score, and it never
compares sequence numbers across providers — which would be meaningless, since each
numbers independently.

The alternative — "newest wins" by timestamp — was rejected. Provider clocks are not
comparable, and it would make the displayed score flip between providers as their
lag varies. A fan watching the screen would see runs go backwards.

`GET /matches/:id/providers` exposes both providers' stored state, which is how a
disagreement gets diagnosed.

**Failover is deliberately not implemented.** During a primary outage the API keeps
serving the last good primary state, which is correct but increasingly stale. The
implementation I would add: switch to the secondary when the primary has had no
successful update for N seconds, latch the switch for a cooldown so it cannot
oscillate, keep serving the secondary until the primary is ahead again, and expose
which provider is being served — clients need to know they are on a fallback. The
hard part is not the switch but the hand-back: the two providers' sequence spaces
are unrelated, so "ahead" has to be defined in terms of each provider's own
progress, not a comparison between them.

## Failure recovery

**Our process crashes.** The transaction is the recovery boundary. A crash mid-write
rolls back; the provider's retry is applied as if the first attempt never happened.

The one genuinely ambiguous window is a crash _after_ commit but _before_ the `200`
reaches the provider. The provider sees a timeout and resends. The ledger row is
already committed, so the retry is recognised as a duplicate and nothing changes.
This is why the ledger and the data must share a transaction: if the ledger were
written separately, that window would either double-apply or lose the message.

Hence the documented contract: **`200` means stored, do not resend. Anything else —
including no answer — means resend with the same `deliveryId`.**

**A provider fails.** A failed poll changes nothing in storage; stored data is still
served, and the failure is visible in `/providers` and in the logs. A 503, a
timeout, a connection refusal and a response for the wrong match are all handled the
same way: ignore and retry later. This is covered by tests.

**The database is unavailable.** Reads and the webhook answer `503` with
`Retry-After`, which tells the provider to resend rather than drop the message.
At startup the service retries transient database errors for about 15 seconds, so
`docker compose up` works regardless of which container becomes ready first.

**Restart.** All state is in PostgreSQL; nothing that matters lives in memory. After
a restart the service serves the same score, status and commentary, and the ledger
still recognises earlier delivery ids. Migrations run on every start under an
advisory lock, so concurrent starts cannot apply them twice. The only in-memory
state is poller health, which describes this process, not the match.

## Caching

**There is no cache, on purpose.** At one match and a local Postgres, a cache would
add staleness and an invalidation bug for no measurable gain, and a stale live score
is worse than a slow one.

What is in place instead: `Cache-Control: no-cache` on reads, so clients and any
proxy revalidate rather than serve a stale score from their own cache. The read
queries are single-row primary-key lookups, and commentary is covered by an index
on `(match_id, provider, sequence, ball_id)` that serves the query from the index
order with no sort.

When reads outgrow the database, the order I would add caching:

1. A **1–2 second TTL** on the score response, in Redis. Fans tolerate a second;
   the hit rate at fan-out scale is enormous. This alone absorbs most read traffic.
2. **Write-through invalidation** on the match key, so a correction is visible
   immediately rather than at TTL expiry.
3. **Commentary pages keyed by cursor.** Old pages never change, so they cache
   almost indefinitely; only the newest page needs a short TTL.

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

## Limits

Stated plainly, because a reviewer should not have to find these by reading the
code:

- **The poller assumes one instance.** Several would each poll and each write. The
  stored result stays correct, but the work and the provider load multiply.
  Ingestion itself does not assume a single process.
- **No automatic failover.** Described above, deliberately unimplemented.
- **No authentication on the webhook.** In production it would verify a provider
  signature over the raw body before parsing.
- **Long correction chains are untested at length.** A ball corrected hundreds of
  times works by the same rule, but only the two- and three-revision cases are
  exercised.
- **A wiped database loses everything.** Durability relies on PostgreSQL; there is
  no replay from the providers.
- **Fan-out to subscribers is out of scope.** There is no WebSocket or SSE layer;
  clients poll the read API.

## Assumptions

1. **`occurredAt` and `asOf` never decide a winner.** They are stored and returned
   as information. A stale response can carry a recent timestamp, so trusting it
   would be a bug — there is a test for exactly this.
2. **A missing commentary sequence is normal.** Gaps are expected and are not
   waited for: the score is served immediately, and a late ball is inserted in
   sequence order when it arrives.
3. **`sequence` is per provider per match**, and comparable only within that pair.
4. **Status comes from the snapshot.** A match with no snapshot yet is reported as
   `scheduled` with null score fields.
5. **A provider never lowers a revision meaningfully.** An equal or lower revision
   is treated as a repeat and ignored, as the brief specifies.
6. **One client-facing match maps to at most one match per provider**, enforced by a
   unique constraint.
7. **Provider payloads are bounded.** Validation caps string lengths and list sizes,
   and the poller caps response size, so a malformed provider cannot exhaust memory.
8. **Clients are trusted.** Reads are rate-limited as a safety net; the webhook is
   not, because throttling a provider would delay live data.
