"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { telegramWebApp } from "./telegram-web-app";

// Sign in with Telegram. Inside Telegram (Mini App) it happens on its own;
// in a browser it shows Telegram's Login Widget.

async function signIn(body: unknown) {
  const response = await fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (response.ok) return null;
  return ((await response.json().catch(() => ({}))) as { error?: string }).error ?? "Sign-in failed.";
}

const noSubscription = () => () => {};

export function SignIn({ botUsername, ready }: { botUsername: string | null; ready: boolean }) {
  const widget = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const inTelegram = useSyncExternalStore(noSubscription, () => telegramWebApp() !== null, () => false);

  useEffect(() => {
    const app = telegramWebApp();
    if (app) {
      app.ready();
      app.expand();
      void signIn({ initData: app.initData }).then((failed) => (failed ? setError(failed) : window.location.reload()));
      return;
    }
    if (!ready || !botUsername || !widget.current) return;
    (window as unknown as { onBoardTelegramAuth: (user: unknown) => void }).onBoardTelegramAuth = (user) => {
      void signIn({ widget: user }).then((failed) => (failed ? setError(failed) : window.location.reload()));
    };
    const script = document.createElement("script");
    script.src = "https://telegram.org/js/telegram-widget.js?22";
    script.async = true;
    script.dataset.telegramLogin = botUsername;
    script.dataset.size = "large";
    script.dataset.onauth = "onBoardTelegramAuth(user)";
    script.dataset.requestAccess = "write";
    widget.current.replaceChildren(script);
  }, [botUsername, ready]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-surface p-4">
      <section className="ui-panel w-full max-w-md space-y-4 p-6">
        <h1 className="text-xl font-semibold tracking-tight">Pronto Team Board</h1>
        {!ready ? (
          <p className="text-sm text-muted">
            The board&apos;s Telegram bot isn&apos;t connected yet. Set BOARD_TELEGRAM_BOT_TOKEN, then send /setup with the setup code in the team&apos;s Telegram group.
          </p>
        ) : inTelegram ? (
          <p className="text-sm text-muted">Signing you in with Telegram…</p>
        ) : (
          <>
            <p className="text-sm text-muted">Sign in with the Telegram account you use in the team group.</p>
            <div ref={widget} />
          </>
        )}
        {error && <p role="alert" className="rounded-lg border border-danger bg-danger-bg px-3 py-2 text-sm">{error}</p>}
      </section>
    </main>
  );
}
