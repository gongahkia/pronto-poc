-- Operator TOTP MFA, one-time recovery codes and per-account login delay.
-- Secrets are AES-256-GCM encrypted with PRONTO_SECRETS_KEY; recovery codes are hashed.
create table user_mfa_totp (
  user_id uuid primary key references users(id) on delete cascade,
  secret_encrypted text,
  confirmed_at timestamptz,
  pending_secret_encrypted text,
  pending_created_at timestamptz,
  last_used_step bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((secret_encrypted is null) = (confirmed_at is null))
);

create table user_mfa_recovery_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  code_hash text not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, code_hash)
);
create index user_mfa_recovery_codes_user_idx on user_mfa_recovery_codes(user_id) where used_at is null;

-- Keys are HMACs of a normalised email or MFA user id, never raw identifiers.
create table auth_login_delays (
  key text primary key,
  attempts integer not null check (attempts > 0),
  next_allowed_at timestamptz not null,
  updated_at timestamptz not null default now()
);
create index auth_login_delays_updated_idx on auth_login_delays(updated_at);
