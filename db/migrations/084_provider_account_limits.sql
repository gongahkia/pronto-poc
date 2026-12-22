-- What a model provider last told us about our account's daily request limit.
--
-- Groq's limit belongs to the account, so every business, both workers and
-- local live runs share it. Each response reports what is left; the latest
-- figure is kept here so all processes can see it. Not tenant data.
-- blocked_until: set when the provider asks for a long wait (limit used up).
create table if not exists provider_account_limits (
  provider text not null,
  model text not null,
  limit_requests integer check (limit_requests > 0),
  remaining_requests integer check (remaining_requests >= 0),
  observed_at timestamptz not null default now(),
  blocked_until timestamptz,
  primary key (provider, model)
);
