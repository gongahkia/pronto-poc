create table if not exists workspace_invitations (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients(id) on delete cascade,
  email text not null,
  name text not null,
  token_hash text not null unique,
  created_by uuid not null references users(id),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists workspace_invitations_client_idx on workspace_invitations(client_id);
