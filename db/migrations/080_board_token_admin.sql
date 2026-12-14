-- Agent keys can opt in to admin access: such a key acts as its operator
-- across the admin (except MFA-confirmed actions), through the board MCP
-- server and the admin API. Existing keys stay board-only.
alter table board_tokens add column if not exists admin boolean not null default false;
