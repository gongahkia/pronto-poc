function positiveMinutes(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= 1 ? Math.min(value, 7 * 24 * 60) : fallback;
}

/**
 * Minutes an `uncertain` outbound row keeps blocking later replies in its
 * thread (`PRONTO_UNCERTAIN_BLOCK_MINUTES`, default 30). The row itself stays
 * uncertain for operator reconciliation and is never resent automatically.
 */
export function uncertainBlockMinutes(): number {
  return positiveMinutes("PRONTO_UNCERTAIN_BLOCK_MINUTES", 30);
}

/**
 * Quiet period after the latest verified native owner reply before AI answers
 * new customer messages again (`PRONTO_OWNER_QUIET_RESUME_MINUTES`, default 30).
 */
export function ownerQuietResumeMinutes(): number {
  return positiveMinutes("PRONTO_OWNER_QUIET_RESUME_MINUTES", 30);
}
