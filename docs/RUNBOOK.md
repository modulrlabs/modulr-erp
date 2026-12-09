# Modulr ERP — Production Operations & Incident Runbook

**Application:** Businezz ERP + POS Multi-Tenant SaaS (Modulr ERP)  
**Target Environment:** 1 GB RAM Ubuntu VPS behind Tailscale SSH/Portainer + Caddy TLS + Docker Compose / Gunicorn (`gunicorn.conf.py`) + PostgreSQL 16  
**Timezone:** `Asia/Colombo` (`UTC+05:30`)

---

## 1. Access & Security Boundaries

- **Admin / SSH Access:** Connect ONLY over the Tailscale private network (`tailscale up`) using SSH key authentication (`PasswordAuthentication no`). OCI/cloud public admin ports (22, 9000/9443 Portainer, 5432 Postgres) remain closed to `0.0.0.0/0`.
- **Health Check Endpoint:** `GET https://<domain>/api/health/` (unauthenticated, unthrottled, returns `200 {"status":"ok","db":"ok","version":"..."}` or `503 {"status":"error","db":"error","version":"..."}`).
- **Observability:**
  - Backend Sentry initializes ONLY when `SENTRY_DSN` is set (`send_default_pii=False`, scrubbing Authorization headers, cookies, passwords, tokens, PINs, phone numbers, and request bodies for `/api/auth/*` and `/api/sales/offline-sync/`).
  - Frontend Sentry initializes ONLY when `VITE_SENTRY_DSN` is set (`replaysSessionSampleRate=0`, PII stripped).

---

## 2. Routine Deployment Procedure

1. Connect via Tailscale SSH and verify baseline health before deploying:
   ```bash
   curl -fsS https://<domain>/api/health/
   git fetch --tags origin
   ```
2. Record the currently running git tag/commit (your instant rollback target):
   ```bash
   git rev-parse --short HEAD
   git describe --tags --exact-match 2>/dev/null || true
   ```
3. Take an immediate pre-deploy database snapshot:
   ```bash
   mkdir -p /var/backups/businezz-erp
   docker exec -t <postgres_container> pg_dumpall -U postgres | gzip > /var/backups/businezz-erp/predeploy-$(date +%Y%m%d-%H%M%S).sql.gz
   ```
4. Pull the target release tag / branch and build & migrate:
   ```bash
   git checkout <release-tag>
   cd frontend && npm ci && npm run build && cd ..
   docker compose build backend
   docker compose run --rm backend python manage.py migrate --noinput
   docker compose up -d --remove-orphans backend caddy
   ```
5. Verify health check & smoke endpoints post-deploy:
   ```bash
   curl -fsS https://<domain>/api/health/
   ```
   Confirm JSON shows `"status": "ok"`, `"db": "ok"`, and updated `"version"`.

---

## 3. Rollback to Previous Tag

If `/api/health/` fails (`503` / non-200) or Sentry flags a regression after release:

1. Check recent migrations before rolling back code:
   ```bash
   docker compose run --rm backend python manage.py showmigrations
   ```
   - If the failed release added DB migrations that must be reverted:
     ```bash
     docker compose run --rm backend python manage.py migrate <app_label> <previous_migration_name>
     ```
2. Check out the previous known-good release tag and rebuild frontend + backend:
   ```bash
   git checkout <previous-tag>
   cd frontend && npm ci && npm run build && cd ..
   docker compose build backend
   docker compose up -d backend caddy
   ```
3. Confirm recovery via `curl -fsS https://<domain>/api/health/` and tail logs for 3–5 minutes.

---

## 4. Checking Logs & Diagnostics

- **Backend (Gunicorn / Django) logs:**
  ```bash
  docker compose logs --tail=200 -f backend
  ```
- **Caddy reverse proxy logs (HTTP 502/504, TLS):**
  ```bash
  docker compose logs --tail=200 -f caddy
  ```
- **PostgreSQL logs & active connections / locks:**
  ```bash
  docker compose logs --tail=100 postgres
  docker exec -it <postgres_container> psql -U postgres -d businezz_erp -c "SELECT pid, state, wait_event_type, left(query, 80) FROM pg_stat_activity WHERE datname='businezz_erp';"
  ```
- **VPS Resource Check (1 GB RAM VPS):**
  ```bash
  free -m
  docker stats --no-stream
  ```
  - Gunicorn is capped at `workers = 2` (`gthread`, `threads = 4`, `max_requests = 1000`, `max_requests_jitter = 100`) in `backend/gunicorn.conf.py` to keep Python RSS inside safe RAM limits.

---

## 5. Backup & Step-by-Step Database Restore

### Verify Backups Safely Without Touching Production
Run the verification script regularly (never connects to production DB; uses a `--network none` throwaway container):
```bash
./scripts/restore_test.sh /var/backups/businezz-erp
```
Verify the final line reads `RESTORE VERIFICATION: PASS` with expected shop, invoice, and product counts.

### Emergency Full Production Restore (Step-by-Step)
> **CAUTION:** Only run after stopping writes (`backend`) and taking an emergency forensic copy of current volumes.

1. Stop application writes cleanly:
   ```bash
   docker compose stop backend
   ```
2. Backup the broken state first (in case forensic recovery is needed):
   ```bash
   docker exec -t <postgres_container> pg_dumpall -U postgres | gzip > /var/backups/businezz-erp/emergency-before-restore-$(date +%Y%m%d-%H%M%S).sql.gz
   ```
3. Verify the target restore file cleanly in isolation first:
   ```bash
   ./scripts/restore_test.sh /var/backups/businezz-erp
   ```
4. Recreate database or restore into a clean Postgres volume/container:
   ```bash
   docker exec -i <postgres_container> psql -U postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'businezz_erp' AND pid <> pg_backend_pid();"
   docker exec -i <postgres_container> dropdb -U postgres --if-exists businezz_erp
   gzip -dc /var/backups/businezz-erp/<chosen-backup>.sql.gz | docker exec -i <postgres_container> psql -U postgres
   ```
5. Start `backend` and verify `/api/health/`:
   ```bash
   docker compose start backend
   curl -fsS https://<domain>/api/health/
   ```

---

## 6. Rotating Secrets

Rotate secrets quarterly or immediately upon suspected exposure:

1. **Django `SECRET_KEY`:**
   - Generate new secret:
     ```bash
     python3 -c "import secrets; print(secrets.token_urlsafe(50))"
     ```
   - Update `SECRET_KEY` in production `.env`, restart `backend` (`docker compose up -d backend`). Note: rotating `SECRET_KEY` invalidates active JWT access/refresh tokens (`POST /api/auth/login/` required for active users; queued offline bills remain safe in IndexedDB for 72h and will sync once the user re-authenticates).
2. **PostgreSQL Password (`DB_PASSWORD`):**
   - Run `ALTER USER <db_user> WITH PASSWORD '<new_strong_password>';` inside Postgres, update `DB_PASSWORD` in `.env`, then restart `backend`.
3. **Sentry DSNs (`SENTRY_DSN`, `VITE_SENTRY_DSN`):**
   - Revoke/rotate key in Sentry Project Settings -> Client Keys (DSN), update `.env`, rebuild frontend if `VITE_SENTRY_DSN` changed, and restart services.

---

## 7. Health Check Failure Alerting & Escalation

Configure your external uptime monitor (e.g., UptimeRobot / BetterStack / cron curl) to poll `GET https://<domain>/api/health/` every **60 seconds** (alert after 2 consecutive failures or HTTP `!= 200`).

| Severity | Condition | Primary Contact | Backup Escalation | Initial Response SLA |
| :--- | :--- | :--- | :--- | :--- |
| **SEV-1 (Outage)** | `/api/health/` returns `503` or connection refused for > 2 min | On-call Backend Lead (WhatsApp / Phone: `074 208 4292` / team Pager) | Platform SuperAdmin / DevOps Lead | 15 minutes |
| **SEV-2 (Degraded)** | Elevated Sentry 5xx spike or high latency | Assigned Release Owner for current tag | Backend Lead | 1 hour |

**First 3 Actions on SEV-1 Health Alert:**
1. Run `curl -i https://<domain>/api/health/` to distinguish reverse proxy failure (`502`) vs database failure (`503` `"db": "error"`).
2. Check RAM / OOM kills (`dmesg -T | grep -i oom` and `docker stats --no-stream`) and `docker compose logs --tail=100 backend postgres caddy`.
3. If `503` due to DB restart/connection saturation, verify Postgres health and restart `backend` (`docker compose restart backend`). If immediately post-deploy, roll back via Section 3.
