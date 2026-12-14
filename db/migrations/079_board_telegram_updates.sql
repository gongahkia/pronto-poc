-- Telegram redelivers a webhook update when it doesn't get a quick answer
-- (e.g. a slow cold start), which ran the same /task twice. Each update id is
-- claimed here before it's handled, so a redelivery is ignored.
create table if not exists board_telegram_updates (
  bot_username text not null,
  update_id bigint not null,
  received_at timestamptz not null default now(),
  primary key (bot_username, update_id)
);
create index if not exists board_telegram_updates_received on board_telegram_updates(received_at);
