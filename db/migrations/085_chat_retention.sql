-- How long each business keeps customer chats. No row means Pronto's default
-- (PRONTO_RETENTION_DAYS, 180 days when unset).
-- locked_by_operator: Pronto set this period and the business can't change it.
create table if not exists chat_retention_settings (
  client_id uuid primary key references clients(id) on delete cascade,
  days integer check (days between 30 and 730),
  locked_by_operator boolean not null default false,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);
