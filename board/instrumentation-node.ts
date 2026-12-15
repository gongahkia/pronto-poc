import { logWarn } from "./lib/log";
import { setUpTelegram } from "./lib/telegram";

// Not awaited: a slow Telegram API must not hold up the first request.
setUpTelegram().catch((error) => logWarn("board.telegram_setup_failed", { error }));
