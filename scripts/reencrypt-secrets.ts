import { getPool } from "../src/lib/db";
import { reencryptStoredSecrets } from "../src/lib/secret-reencryption";

// Usage: pnpm secrets:reencrypt            (dry run: lists rows that would change)
//        pnpm secrets:reencrypt --apply    (rewrites them under PRONTO_SECRETS_KEY)
// Set PRONTO_SECRETS_KEY_PREVIOUS to the old key while rotating. See docs/security/secret-key-rotation.md.
const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--apply" && arg !== "--dry-run") || (args.includes("--apply") && args.includes("--dry-run"))) {
  console.error("Usage: pnpm secrets:reencrypt [--dry-run | --apply]");
  process.exit(2);
}
const apply = args.includes("--apply");

async function main() {
  const report = await reencryptStoredSecrets({
    apply,
    log: (change) => console.log(JSON.stringify({
      event: apply ? "secrets.reencrypted" : "secrets.reencrypt_planned", ...change,
    })),
  });
  console.log(JSON.stringify({
    event: "secrets.reencrypt_completed",
    mode: apply ? "apply" : "dry-run",
    keyId: report.keyId,
    scanned: report.scanned,
    changed: report.changes.length,
  }));
  if (!apply && report.changes.length) console.log("Dry run only. Re-run with --apply to rewrite these rows.");
  await getPool().end();
}

main().catch(async (error) => {
  // Never print row contents; decryption errors name the key id, not secrets.
  console.error(error instanceof Error ? error.message : "Re-encryption failed.");
  await getPool().end();
  process.exit(1);
});
