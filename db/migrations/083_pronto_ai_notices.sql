-- Pronto AI raises things in the owner's chat without being asked: new
-- handovers, and gaps in the business rules that keep coming up.
--
-- pronto_ai_gaps: groups of customer questions the rules didn't cover, kept up
-- to date by the owner worker. A gap is raised in chat once (notified_at) when
-- two or more customers hit it, or when it has stayed open for three days.
-- pronto_ai_gap_checks: when each business's gaps were last worked out.
-- pronto_ai_notice_reads: how far each person has read Pronto AI's notices.
create table if not exists pronto_ai_gaps (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients(id) on delete cascade,
  summary text not null check (length(summary) between 1 and 200),
  question_count integer not null default 0,
  customer_count integer not null default 0,
  example_conversation_id uuid,
  first_seen timestamptz not null,
  last_seen timestamptz not null,
  status text not null default 'open' check (status in ('open', 'dismissed', 'resolved')),
  notified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, client_id)
);
create index if not exists pronto_ai_gaps_open on pronto_ai_gaps (client_id, status, notified_at);

create table if not exists pronto_ai_gap_checks (
  client_id uuid primary key references clients(id) on delete cascade,
  checked_at timestamptz not null
);

create table if not exists pronto_ai_notice_reads (
  client_id uuid not null references clients(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  seen_until timestamptz not null,
  primary key (client_id, user_id)
);
