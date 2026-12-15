// Runs once when the board server starts: connects the Telegram bot.
// The Node-only work lives in instrumentation-node.ts so the edge bundle never pulls in pg.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./instrumentation-node");
  }
}
