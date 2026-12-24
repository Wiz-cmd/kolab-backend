#!/usr/bin/env bash
# =============================================================================
# Kolab — Migrate from expired Render Postgres to Neon (permanent free tier)
# =============================================================================
# Usage:
#   DATABASE_URL="postgresql://user:pass@ep-xxx-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require" \
#   ./scripts/migrate-to-neon.sh
#
# This script:
#   1. Generates the Prisma client
#   2. Applies all committed migrations to Neon
#   3. Seeds the database (provinces, hotspots, demo users, captcha config)
#   4. Verifies the connection
# =============================================================================
set -euo pipefail

DATABASE_URL="${DATABASE_URL:?DATABASE_URL is required. Export your Neon pooled connection string first.}"

echo "[migrate-to-neon] Step 1: Generating Prisma client..."
npx prisma generate

echo "[migrate-to-neon] Step 2: Applying migrations..."
npx prisma migrate deploy

echo "[migrate-to-neon] Step 3: Seeding database..."
npx prisma db seed

echo "[migrate-to-neon] Step 4: Verifying connection..."
npx prisma db execute --stdin <<'SQL'
SELECT 'Neon connection OK' AS status, count(*) AS users FROM "users";
SQL

echo "[migrate-to-neon] Migration complete. Your Kolab database is now on Neon."
