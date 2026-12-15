-- The team board moved out of Pronto into its own app (board/ in this repo,
-- with its own database and Telegram bot). Pronto keeps only the operator
-- agent keys: board tokens that had admin access become plain agent keys,
-- board-only tokens go (the board app issues its own).
-- Apply only after the cards have been copied into the board app.
delete from board_tokens where admin = false;
alter table board_tokens rename to operator_agent_keys;
alter table operator_agent_keys drop column admin;
drop table if exists board_cards;
drop table if exists board_telegram_links;
drop table if exists board_telegram_users;
drop table if exists board_telegram_config;
drop table if exists board_telegram_updates;
