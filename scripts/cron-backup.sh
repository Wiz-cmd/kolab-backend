#!/usr/bin/env bash
# =============================================================================
# Kolab - Daily Database Backup Cron Job
# =============================================================================
# Add to crontab:
#   0 3 * * * /path/to/kolab-backend-updated/scripts/cron-backup.sh
#
# Environment variables:
#   DATABASE_URL       - PostgreSQL connection string (required)
#   BACKUP_DIR         - Backup directory (default: /var/backups/kolab)
#   KEEP_DAYS          - Days to retain backups (default: 14)
#   S3_BACKUP_BUCKET   - Optional S3 bucket for offsite backup
#   S3_ENDPOINT        - S3-compatible endpoint (for R2, etc.)
#   S3_ACCESS_KEY_ID   - S3 access key
#   S3_SECRET_ACCESS_KEY - S3 secret key
# =============================================================================
set -euo pipefail

DATABASE_URL="${DATABASE_URL:?DATABASE_URL is required}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/kolab}"
KEEP_DAYS="${KEEP_DAYS:-14}"
TIMESTAMP="$(date +%Y%m%d_%H%M%S)"
BACKUP_FILE="${BACKUP_DIR}/kolab_${TIMESTAMP}.sql.gz"

mkdir -p "$BACKUP_DIR"

echo "[$(date -Iseconds)] Starting database backup..."

# Create database dump
pg_dump --no-owner --no-privileges --verbose "$DATABASE_URL" | gzip > "$BACKUP_FILE"

echo "[$(date -Iseconds)] Backup completed: $BACKUP_FILE ($(du -h "$BACKUP_FILE" | cut -f1))"

# Prune old backups
find "$BACKUP_DIR" -name "kolab_*.sql.gz" -mtime "+${KEEP_DAYS}" -delete
echo "[$(date -Iseconds)] Pruned backups older than ${KEEP_DAYS} days."

# Optional: Offsite copy to S3-compatible storage (Cloudflare R2, etc.)
if [ -n "${S3_BACKUP_BUCKET:-}" ] && [ -n "${S3_ACCESS_KEY_ID:-}" ] && [ -n "${S3_SECRET_ACCESS_KEY:-}" ]; then
    echo "[$(date -Iseconds)] Copying backup to S3..."
    AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" \
    AWS_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY" \
    aws s3 cp "$BACKUP_FILE" "s3://${S3_BACKUP_BUCKET}/kolab_${TIMESTAMP}.sql.gz" \
        --endpoint-url "${S3_ENDPOINT:-https://s3.amazonaws.com}" \
        --region "${S3_REGION:-auto}"
    echo "[$(date -Iseconds)] Offsite backup completed."
fi

echo "[$(date -Iseconds)] Backup job finished."
