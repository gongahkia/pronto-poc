# Database backups

Neon's free plan only lets us go back 6 hours, so we make our own daily copy.
It costs nothing: a scheduled job in a **private** GitHub repository does the
work, so nothing extra runs on Render.

Each day the job:
1. copies the database with `pg_dump`;
2. restores the copy into a throwaway database and checks it matches;
3. encrypts it, uploads it as a private release and keeps the newest 14.

A failed run emails the repository's owner (GitHub's default).

**Never run it from this repository.** It is public, so anyone could download
the files. The job refuses to run in a public repository.

## Set it up once
1. Make the key pair on a founder's laptop. Keep `backup.key` in a password
   manager and nowhere else. **If it is lost, no backup can be opened.**
   ```sh
   openssl req -x509 -newkey rsa:4096 -nodes -days 3650 -subj "/CN=Pronto backups" -keyout backup.key -out backup.crt
   ```
2. Create a private repository. Add `backup.sh`, `backup.crt` and `workflow.yml`
   (as `.github/workflows/backup.yml`) from `deploy/backup/`.
3. Add the secret `SOURCE_DATABASE_URL`: the direct (not pooled) Neon address of
   a role that can read every table.
4. Run the job once by hand and check that a release appears.

## Restore
Create a new, empty database first. The script refuses one that has tables.
Needs OpenSSL 3 and PostgreSQL 18 tools.
```sh
TARGET_DATABASE_URL=... deploy/backup/restore.sh pronto-<time>.dump.cms backup.key
```
Then:
- Apply access for the app's own database role; backups leave roles out.
- Use the same `PRONTO_SECRETS_KEY` as before, or saved Instagram connections
  can't be read. Keep a copy of it in the password manager too.
- Repeat any customer erasure made since the backup. Deleted chats stay in
  backups for up to 14 days.
