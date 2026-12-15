import type { ReactNode } from "react";
import Script from "next/script";
import "./globals.css";

export const metadata = { title: "Pronto team board" };
export const viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // telegram-web-app.js sets CSS variables on <html> before React hydrates.
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen bg-background text-foreground antialiased">
        {/* Telegram's Mini App bridge. Outside Telegram it does nothing. */}
        <Script src="https://telegram.org/js/telegram-web-app.js" strategy="beforeInteractive" />
        {children}
      </body>
    </html>
  );
}
