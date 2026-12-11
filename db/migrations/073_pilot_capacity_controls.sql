-- Owner work (rule imports, voice previews, Insights) may use only a share of the
-- daily private-pilot allowance; the remainder is kept for customer replies.
-- The existing calls/reserved_tokens columns remain the combined totals.
alter table private_pilot_usage
  add column if not exists owner_calls integer not null default 0,
  add column if not exists owner_reserved_tokens bigint not null default 0;

-- Rapid customer follow-ups join one model turn. Superseded jobs are skipped
-- with a reason and point at the job whose turn answered them.
alter table inbound_jobs
  add column if not exists skip_reason text,
  add column if not exists coalesced_into uuid references inbound_jobs(id) on delete set null;

create index if not exists inbound_jobs_coalesced_into_idx
  on inbound_jobs (coalesced_into) where coalesced_into is not null;
