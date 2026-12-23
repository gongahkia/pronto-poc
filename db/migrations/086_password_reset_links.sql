-- One-time links an operator gives a business user who forgot their password.
-- Only a hash of the token is kept. A new link replaces the user's earlier ones.
create table if not exists password_reset_links (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  created_by uuid references users(id) on delete set null,
  expires_at timestamptz not null,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists password_reset_links_user_idx on password_reset_links(client_id, user_id);
