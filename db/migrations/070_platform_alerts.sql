-- Platform alert email sent from Pronto itself (not from a business channel).
-- One row per alert step and recipient; dedupe_key makes each step idempotent.
-- States follow the outbox convention: sending (leased), sent, failed (safe to
-- retry), uncertain (provider acceptance unknown; reconcile before retrying),
-- plus skipped when the platform sender is not configured.
create table if not exists platform_alert_deliveries (
  id uuid primary key default gen_random_uuid(),
  dedupe_key text not null unique,
  kind text not null check (kind in ('owner_handover','owner_reminder','operator_stuck_handover','operator_health')),
  client_id uuid references clients(id) on delete cascade,
  escalation_id uuid references escalations(id) on delete cascade,
  recipient text not null,
  status text not null check (status in ('sending','sent','failed','uncertain','skipped')),
  attempt_count integer not null default 0,
  lease_expires_at timestamptz,
  error text,
  provider_message_id text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists platform_alert_deliveries_escalation_idx
  on platform_alert_deliveries (escalation_id, kind) where escalation_id is not null;
create index if not exists platform_alert_deliveries_status_idx
  on platform_alert_deliveries (status, updated_at);

-- Operator health alerts are throttled per condition across worker processes.
create table if not exists platform_alert_throttles (
  condition text primary key,
  last_attempt_at timestamptz not null
);
