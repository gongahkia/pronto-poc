create table if not exists instagram_oauth_attempts (
  nonce_hash text primary key,
  client_id uuid not null references clients(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  channel_id uuid not null references channels(id) on delete cascade,
  channel_revision timestamptz not null,
  expires_at timestamptz not null,
  consumed_at timestamptz
);
create unique index if not exists channels_private_instagram_account_idx on channels(external_id)
  where kind='instagram' and settings->>'privatePilot'='true' and external_id is not null;
