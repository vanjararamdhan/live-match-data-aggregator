export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** Append only. Never edit a migration that has already been released. */
export const migrations: readonly Migration[] = [
  {
    version: 1,
    name: 'initial schema',
    sql: `
      CREATE TABLE matches (
        id               text PRIMARY KEY,
        name             text NOT NULL,
        primary_provider text NOT NULL CHECK (primary_provider IN ('provider-a', 'provider-b')),
        created_at       timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE provider_matches (
        provider          text NOT NULL CHECK (provider IN ('provider-a', 'provider-b')),
        provider_match_id text NOT NULL,
        match_id          text NOT NULL REFERENCES matches (id),
        PRIMARY KEY (provider, provider_match_id),
        UNIQUE (match_id, provider)
      );

      -- Newest snapshot per match and provider.
      CREATE TABLE provider_scores (
        match_id      text NOT NULL,
        provider      text NOT NULL,
        sequence      bigint NOT NULL CHECK (sequence >= 0),
        revision      integer NOT NULL CHECK (revision >= 1),
        status        text NOT NULL CHECK (
          status IN ('scheduled', 'live', 'innings_break', 'completed', 'abandoned')
        ),
        innings       integer NOT NULL CHECK (innings >= 1),
        runs          integer NOT NULL CHECK (runs >= 0),
        wickets       integer NOT NULL CHECK (wickets >= 0),
        overs         text NOT NULL,
        provider_time timestamptz,
        updated_at    timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (match_id, provider),
        FOREIGN KEY (match_id, provider) REFERENCES provider_matches (match_id, provider)
      );

      -- Newest revision per logical ball.
      CREATE TABLE provider_commentary (
        match_id    text NOT NULL,
        provider    text NOT NULL,
        ball_id     text COLLATE "C" NOT NULL,
        sequence    bigint NOT NULL CHECK (sequence >= 0),
        revision    integer NOT NULL CHECK (revision >= 1),
        innings     integer NOT NULL CHECK (innings >= 1),
        over_number integer NOT NULL,
        ball_number integer NOT NULL,
        text        text NOT NULL,
        occurred_at timestamptz,
        updated_at  timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (match_id, provider, ball_id),
        FOREIGN KEY (match_id, provider) REFERENCES provider_matches (match_id, provider)
      );

      CREATE INDEX provider_commentary_order_idx
        ON provider_commentary (match_id, provider, sequence, ball_id);

      -- Idempotency ledger for pushed messages.
      CREATE TABLE push_deliveries (
        provider     text NOT NULL,
        delivery_id  text NOT NULL,
        match_id     text NOT NULL REFERENCES matches (id),
        payload_hash text NOT NULL,
        received_at  timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (provider, delivery_id)
      );
    `,
  },
];
