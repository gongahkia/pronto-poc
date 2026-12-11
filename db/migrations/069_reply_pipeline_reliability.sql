-- Outbound retry backoff. Existing rows stay immediately eligible.
alter table outbound_messages add column if not exists available_at timestamptz not null default now();
create index if not exists outbound_messages_retry_ready_idx
  on outbound_messages (available_at, created_at, id)
  where status in ('pending', 'failed');

-- Fair inbound claiming: when a worker last started a job for each business.
-- Operational metadata only; no message content.
create table if not exists inbound_client_turns (
  client_id uuid primary key references clients(id) on delete cascade,
  last_claimed_at timestamptz not null default now()
);
