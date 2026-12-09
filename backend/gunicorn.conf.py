"""
Gunicorn production configuration tuned for a 1 GB RAM VPS (Docker / systemd).

Memory & Concurrency Budget Reasoning (1 GB RAM VPS):
--------------------------------------------------------------------------------
Total Host RAM: 1,024 MB
- OS kernel + SSH/Tailscale + system daemons:      ~150 MB
- PostgreSQL (shared_buffers + connections + cache): ~180 - 240 MB
- Caddy reverse proxy (TLS + static SPA serving):   ~40 - 60 MB
- Remaining RAM budget for Django + Gunicorn:       ~550 MB max safe envelope

Each Django + DRF + psycopg2 + sentry-sdk worker occupies ~110 - 140 MB RSS.
1. `workers = 2` (default): ~240 - 280 MB total Python RSS, leaving safe Linux
   page-cache and spike headroom without triggering the kernel OOM-killer during
   CSV imports, PDF/report aggregations, or batch offline POS syncs.
2. `worker_class = "gthread"` + `threads = 4`: gives 2 * 4 = 8 concurrent HTTP
   execution slots for I/O-bound Postgres queries without multiplying Python
   interpreter RSS across 4+ processes.
3. `max_requests = 1000` + `max_requests_jitter = 100`: recycles workers cleanly
   to prevent gradual C-extension / memory fragmentation growth, while jitter
   prevents both workers restarting at the exact same second.
4. `timeout = 60` & `graceful_timeout = 30`: plenty of headroom for large CSV
   imports or 50-bill `/api/sales/offline-sync/` batches while bounding hung
   connections.
5. `preload_app = False`: keeps Django/psycopg2 connection pools and Sentry
   client initialization isolated cleanly per forked worker process.

Override via environment variables (`GUNICORN_WORKERS`, `GUNICORN_THREADS`,
`GUNICORN_TIMEOUT`, `GUNICORN_MAX_REQUESTS`, `GUNICORN_BIND`) when scaling up.
--------------------------------------------------------------------------------
"""

import os

bind = os.environ.get('GUNICORN_BIND', '0.0.0.0:8000')
workers = int(os.environ.get('GUNICORN_WORKERS', '2'))
worker_class = os.environ.get('GUNICORN_WORKER_CLASS', 'gthread')
threads = int(os.environ.get('GUNICORN_THREADS', '4'))

timeout = int(os.environ.get('GUNICORN_TIMEOUT', '60'))
graceful_timeout = int(os.environ.get('GUNICORN_GRACEFUL_TIMEOUT', '30'))
keepalive = int(os.environ.get('GUNICORN_KEEPALIVE', '5'))

max_requests = int(os.environ.get('GUNICORN_MAX_REQUESTS', '1000'))
max_requests_jitter = int(os.environ.get('GUNICORN_MAX_REQUESTS_JITTER', '100'))

preload_app = False

# Container-friendly structured logs to stdout/stderr
accesslog = os.environ.get('GUNICORN_ACCESS_LOG', '-')
errorlog = os.environ.get('GUNICORN_ERROR_LOG', '-')
loglevel = os.environ.get('GUNICORN_LOG_LEVEL', 'info')

# Trust proxy headers (Caddy / Nginx on localhost or Docker bridge network)
forwarded_allow_ips = os.environ.get('GUNICORN_FORWARDED_ALLOW_IPS', '127.0.0.1,::1')
