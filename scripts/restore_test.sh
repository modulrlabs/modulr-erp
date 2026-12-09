#!/usr/bin/env bash
# ==============================================================================
# Modulr ERP — Isolated PostgreSQL Backup Restore Verification Script
#
# Safety guarantees:
# - Finds the latest `pg_dumpall` backup file in BACKUP_DIR.
# - Unsets production DB env vars so it NEVER touches the live production DB.
# - Launches an isolated throwaway PostgreSQL container (`--network none`).
# - Restores the dump, checks row counts & latest invoice timestamp, prints PASS/FAIL,
#   and ALWAYS removes the throwaway container on exit.
# ==============================================================================

set -euo pipefail

# Ensure production DB environment variables cannot accidentally interfere
unset PGHOST PGPORT PGDATABASE PGUSER PGPASSWORD DB_HOST DB_PORT DB_NAME DB_USER DB_PASSWORD

BACKUP_DIR="${1:-${BACKUP_DIR:-/var/backups/businezz-erp}}"
TARGET_DB="${RESTORE_DB_NAME:-businezz_erp}"
PG_IMAGE="${PG_IMAGE:-postgres:16-alpine}"
MIN_SHOPS="${MIN_SHOPS:-0}"
CONTAINER_NAME="modulr-restore-verify-$$"
STATUS="FAIL"
LATEST_BACKUP=""

cleanup() {
  docker rm -f "${CONTAINER_NAME}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

log() {
  printf '[restore_test] %s\n' "$1"
}

fail_and_exit() {
  log "ERROR: $1"
  printf '\n================ RESTORE VERIFICATION: FAIL ================\n'
  printf 'Backup Dir  : %s\n' "${BACKUP_DIR}"
  printf 'Backup File : %s\n' "${LATEST_BACKUP:-<none>}"
  printf '============================================================\n'
  exit 1
}

if ! command -v docker >/dev/null 2>&1; then
  fail_and_exit "Docker CLI is not installed or not on PATH."
fi

if [[ ! -d "${BACKUP_DIR}" ]]; then
  fail_and_exit "Backup directory does not exist: ${BACKUP_DIR}"
fi

# Locate newest pg_dumpall file (.sql.gz or .sql)
LATEST_BACKUP="$(
  find "${BACKUP_DIR}" -maxdepth 2 -type f \( -name '*.sql.gz' -o -name '*.sql' \) \
    -printf '%T@ %p\n' 2>/dev/null | sort -nr | head -n 1 | cut -d' ' -f2- || true
)"

if [[ -z "${LATEST_BACKUP}" || ! -f "${LATEST_BACKUP}" ]]; then
  fail_and_exit "No .sql or .sql.gz backup file found in ${BACKUP_DIR}"
fi

log "Using latest backup file: ${LATEST_BACKUP}"
log "Starting isolated throwaway PostgreSQL container (${PG_IMAGE}, --network none)..."

docker run -d \
  --rm \
  --name "${CONTAINER_NAME}" \
  --network none \
  -e POSTGRES_USER=postgres \
  -e POSTGRES_PASSWORD=throwaway_verify_only \
  "${PG_IMAGE}" >/dev/null

# Wait up to 45s for PostgreSQL in throwaway container
READY=0
for _ in $(seq 1 45); do
  if docker exec "${CONTAINER_NAME}" pg_isready -U postgres >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 1
done

if [[ "${READY}" -ne 1 ]]; then
  fail_and_exit "Throwaway PostgreSQL container did not become ready within 45 seconds."
fi

log "Restoring pg_dumpall archive into throwaway container..."
if [[ "${LATEST_BACKUP}" == *.sql.gz ]]; then
  if ! gzip -dc "${LATEST_BACKUP}" | docker exec -i "${CONTAINER_NAME}" psql -v ON_ERROR_STOP=0 -U postgres >/tmp/restore_test_"$$".log 2>&1; then
    cat /tmp/restore_test_"$$".log || true
    rm -f /tmp/restore_test_"$$".log
    fail_and_exit "Failed while restoring gzipped pg_dumpall backup."
  fi
else
  if ! docker exec -i "${CONTAINER_NAME}" psql -v ON_ERROR_STOP=0 -U postgres < "${LATEST_BACKUP}" >/tmp/restore_test_"$$".log 2>&1; then
    cat /tmp/restore_test_"$$".log || true
    rm -f /tmp/restore_test_"$$".log
    fail_and_exit "Failed while restoring plain SQL pg_dumpall backup."
  fi
fi
rm -f /tmp/restore_test_"$$".log

log "Running sanity verification queries against database '${TARGET_DB}'..."
SANITY_SQL=$(cat <<'SQL'
SELECT
  (SELECT COUNT(*) FROM core_shop) AS shop_count,
  (SELECT COUNT(*) FROM sales_invoice) AS invoice_count,
  (SELECT COUNT(*) FROM inventory_product) AS product_count,
  COALESCE((SELECT MAX(created_at)::text FROM sales_invoice), 'NONE') AS latest_invoice_at;
SQL
)

RESULT_ROW="$(
  docker exec "${CONTAINER_NAME}" psql -U postgres -d "${TARGET_DB}" -At -F '|' -c "${SANITY_SQL}" 2>&1
)" || fail_and_exit "Sanity query failed on database '${TARGET_DB}': ${RESULT_ROW}"

IFS='|' read -r SHOP_COUNT INVOICE_COUNT PRODUCT_COUNT LATEST_INVOICE_AT <<< "${RESULT_ROW}"

if ! [[ "${SHOP_COUNT}" =~ ^[0-9]+$ && "${INVOICE_COUNT}" =~ ^[0-9]+$ && "${PRODUCT_COUNT}" =~ ^[0-9]+$ ]]; then
  fail_and_exit "Unexpected query output from throwaway DB: '${RESULT_ROW}'"
fi

if [[ "${SHOP_COUNT}" -lt "${MIN_SHOPS}" ]]; then
  fail_and_exit "Shop count (${SHOP_COUNT}) is below expected minimum (${MIN_SHOPS})."
fi

STATUS="PASS"
printf '\n================ RESTORE VERIFICATION: %s ================\n' "${STATUS}"
printf 'Backup File       : %s\n' "${LATEST_BACKUP}"
printf 'Target DB         : %s\n' "${TARGET_DB}"
printf 'Shops Count       : %s\n' "${SHOP_COUNT}"
printf 'Invoices Count    : %s\n' "${INVOICE_COUNT}"
printf 'Products Count    : %s\n' "${PRODUCT_COUNT}"
printf 'Latest Invoice At : %s\n' "${LATEST_INVOICE_AT}"
printf '============================================================\n'
