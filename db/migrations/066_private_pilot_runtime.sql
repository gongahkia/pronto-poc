create table if not exists private_pilot_settings (
  client_id uuid primary key references clients(id) on delete cascade,
  paused boolean not null default true,
  version bigint not null default 1,
  response_provider text not null default 'groq' check(response_provider='groq'),
  response_model text not null default 'openai/gpt-oss-20b' check(response_model='openai/gpt-oss-20b'),
  daily_call_limit integer not null check(daily_call_limit between 1 and 10000),
  daily_token_limit bigint not null check(daily_token_limit between 1000 and 100000000),
  updated_at timestamptz not null default now()
);
create table if not exists private_pilot_usage (
  client_id uuid not null references private_pilot_settings(client_id) on delete cascade,
  day date not null,
  calls integer not null default 0,
  reserved_tokens bigint not null default 0,
  primary key(client_id,day)
);
