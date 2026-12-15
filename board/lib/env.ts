// Settings for the team board app. It has its own database and Telegram bot
// and shares nothing with Pronto at runtime.

export function optionalEnv(name: string): string | null {
  return process.env[name]?.trim() || null;
}

export function requiredEnv(name: string): string {
  const value = optionalEnv(name);
  if (!value) throw new Error(`${name} is not set.`);
  return value;
}

/** Signs session cookies and derives the Telegram webhook secret. */
export function sessionSecret(): string {
  const secret = requiredEnv("BOARD_SESSION_SECRET");
  if (secret.length < 32) throw new Error("BOARD_SESSION_SECRET must be at least 32 characters.");
  return secret;
}

/** The board's public address. Render sets RENDER_EXTERNAL_URL itself. */
export function publicUrl(): string {
  return (optionalEnv("BOARD_PUBLIC_URL") ?? optionalEnv("RENDER_EXTERNAL_URL") ?? "http://127.0.0.1:3100").replace(/\/$/, "");
}

export const botToken = () => optionalEnv("BOARD_TELEGRAM_BOT_TOKEN");
