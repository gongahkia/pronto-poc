# PRONTO_SECRETS_KEY rotation

Pronto encrypts stored secrets with AES-256-GCM under a key derived (SHA-256)
from `PRONTO_SECRETS_KEY`. This covers:

- channel credentials and encrypted webhook settings (`channels`, `channel_drafts`);
- integration API keys (`integration_credentials`);
- temporary self-serve uploads (`selfserve_sources.transient_file`,
  `selfserve_voice_sessions.transient_file`);
- operator authenticator (TOTP) secrets (`user_mfa_totp`), bound to their user.
  An unscoped `pnpm secrets:reencrypt` run covers them; a business-scoped run
  only covers operators passed in `operatorUserIds`.

Code: `src/lib/secret-envelope.ts` (envelope), `src/lib/channels/credentials.ts`,
`src/lib/integrations/credentials.ts`, `src/lib/secret-reencryption.ts` and
`scripts/reencrypt-secrets.ts`.

## Envelope format

New values are written as `pcv2:<key id>:<b|u>:<base64 ciphertext>` in the
existing ciphertext column; nonce and tag columns are unchanged, so no schema
migration is needed.

- **Key id**: a 16-hex-character fingerprint of the derived key. It is not
  secret. It tells the runtime which key to use and tells the re-encryption
  command which rows still use an old key.
- **Binding**: `b` values are bound to their storage row through AES-GCM
  additional authenticated data: `channel:<channel uuid>` for channel and
  channel-draft credentials, and `integration:<client>:<provider>:<label>` for
  integration keys. A ciphertext copied to another channel or business fails
  authentication. The header is also authenticated, so it cannot be edited to
  claim a value is unbound. Uploads are stored unbound (`u`).
- **Old format**: values without the `pcv2:` prefix (no key id, no binding)
  remain readable with the current or previous key until they are re-encrypted.

Private-pilot Unified Login channels no longer store `META_APP_SECRET`.
Signature checks, OAuth and health checks read it from the environment at use
time. Re-encryption removes copies saved by earlier versions.

## Environment

| Variable | Purpose |
| --- | --- |
| `PRONTO_SECRETS_KEY` | Current key (32+ bytes). All new writes use it. |
| `PRONTO_SECRETS_KEY_PREVIOUS` | Optional. The key being retired. It is used only to decrypt during a rotation. Remove it after re-encryption. |

Set the same values on every web and worker process.

## Re-encryption command

```sh
pnpm secrets:reencrypt          # dry run: prints each row that would change, writes nothing
pnpm secrets:reencrypt --apply  # rewrites those rows under PRONTO_SECRETS_KEY
```

Each row is locked (`select … for update`) and rewritten in its own short
transaction. `updated_at` is not changed, so channel approvals and draft
revisions remain valid. The command is idempotent: a second `--apply` reports
`"changed":0`. If any row cannot be decrypted (for example, the previous key is
missing), the command stops with a non-zero exit before changing that row. It
logs table, row id, business id and reasons only. It never logs secret values.

Reasons: `envelope` (old format, older key or missing binding), `plaintext`
(legacy plaintext columns; the former `channels:encrypt-credentials` behaviour)
and `stored_app_secret` (a private-pilot channel still holding `appSecret`).
`pnpm channels:encrypt-credentials` remains as an alias for `--apply`.

## Rotation procedure

1. Generate a new 32+ byte key in the secrets manager. Set
   `PRONTO_SECRETS_KEY_PREVIOUS=<old key>` and `PRONTO_SECRETS_KEY=<new key>` on
   every web and worker process, then restart. New writes use the new key, and
   existing rows still decrypt.
2. Take a database backup. With the same environment, run
   `pnpm secrets:reencrypt` and review the output. Then run
   `pnpm secrets:reencrypt --apply`, and run it again to confirm `"changed":0`.
3. Remove `PRONTO_SECRETS_KEY_PREVIOUS`, restart, and run channel health checks
   and integration tests. Retire the old key under your retention policy. Old
   backups still need the old key to restore.

Run step 2 once after deploying this version, even without rotating a key. This
binds existing rows and removes stored private-pilot app secrets.

## Limits

- Integration-credential rotation metadata (`last_rotated_at`) describes the
  provider key, not the encryption key, and is not changed by re-encryption.
- The unused legacy `llm_provider_credentials` table is not re-encrypted.
  LLM keys are environment-only.
- Unbound (`u`) channel values written by older test fixtures remain readable.
  After re-encryption, every channel and draft row is bound.
