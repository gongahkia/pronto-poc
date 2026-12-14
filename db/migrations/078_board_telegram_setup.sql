-- Team board Telegram setup from the admin, without server settings:
-- the bot token is stored sealed, the webhook secret only as a hash, the
-- group chat is set by the first /start link from a group, and operators
-- link their Telegram account by a one-time code (matched by Telegram user id).

create table if not exists board_telegram_config (
  id smallint primary key default 1 check (id = 1),
  bot_token_ciphertext text not null,
  bot_token_nonce text not null,
  bot_token_tag text not null,
  bot_username text not null,
  webhook_secret_hash text not null,
  chat_id bigint,
  chat_title text,
  connected_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table board_telegram_users add column if not exists telegram_user_id bigint unique;
alter table board_telegram_users alter column telegram_username drop not null;

create table if not exists board_telegram_links (
  code_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists board_telegram_links_user on board_telegram_links(user_id);
