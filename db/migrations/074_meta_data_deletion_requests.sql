-- Meta data-deletion callback requests (Facebook Login for Business / Unified Login).
-- The callback revokes matching private-pilot Instagram connections at once and
-- records a request for operator follow-up. Meta's user id is stored only as a
-- SHA-256 hash; the confirmation code is the public status lookup key.
create table if not exists meta_data_deletion_requests (
  id uuid primary key default gen_random_uuid(),
  confirmation_code text not null unique check (confirmation_code ~ '^[A-Z0-9]{16,64}$'),
  meta_app_id text not null,
  meta_user_id_sha256 text not null check (meta_user_id_sha256 ~ '^[0-9a-f]{64}$'),
  matched_client_ids uuid[] not null default '{}',
  matched_channel_ids uuid[] not null default '{}',
  status text not null default 'received' check (status in ('received', 'in_progress', 'completed', 'no_data')),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists meta_data_deletion_requests_created_idx
  on meta_data_deletion_requests (created_at desc);
