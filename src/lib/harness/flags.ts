// Dependency-free so model adapters can read it without importing the harness.

/** Customer replies on the harness (PRONTO_HARNESS_REPLIES=1). Off unless explicitly enabled. */
export function harnessRepliesEnabled(): boolean {
  return process.env.PRONTO_HARNESS_REPLIES === "1";
}
