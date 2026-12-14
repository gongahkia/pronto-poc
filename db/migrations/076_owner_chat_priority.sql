-- Owner chat first: while a business owner is chatting with Pronto AI, that
-- business's customer replies wait (they share one model rate limit, and a
-- customer cannot see when a DM was read). On by default; operators can turn
-- it off per business in the admin console. owner_chat_until is a short lease
-- that Pronto AI renews per turn; customer jobs older than three minutes
-- ignore it, so customers are never held for long.
alter table private_pilot_settings
  add column if not exists owner_chat_first boolean not null default true,
  add column if not exists owner_chat_until timestamptz;
