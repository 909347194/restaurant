#!/usr/bin/env bash
# 餐饮系统 · PostgreSQL 每日全量备份
#
# 用法：
#   DATABASE_URL=postgres://restaurant:restaurant@127.0.0.1:5432/restaurant \
#   BACKUP_DIR=/data/backup/restaurant KEEP_DAYS=14 ./scripts/backup-db.sh
#
# 产出：$BACKUP_DIR/restaurant-YYYYMMDD-HHMMSS.dump.gz（自定义格式 pg_dump，带压缩）
# 说明：
#   - 用 pg_dump 自定义格式（-Fc），恢复时可选表、可并行，比纯 SQL 可靠；
#   - 备份完做一次目录校验（pg_restore --list 能读出目录才算成功）；
#   - 默认保留 14 天，超期自动清理；备份目录不存在会自动创建；
#   - 建议挂 crontab：0 3 * * * /opt/restaurant/scripts/backup-db.sh >> /var/log/restaurant-backup.log 2>&1
set -euo pipefail

DATABASE_URL="${DATABASE_URL:-postgres://restaurant:restaurant@127.0.0.1:5432/restaurant}"
BACKUP_DIR="${BACKUP_DIR:-/data/backup/restaurant}"
KEEP_DAYS="${KEEP_DAYS:-14}"

mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
TMP_FILE="$BACKUP_DIR/restaurant-$STAMP.dump"
OUT_FILE="$TMP_FILE.gz"

echo "[backup] $(date '+%F %T') dump -> $OUT_FILE"
pg_dump --dbname="$DATABASE_URL" --format=custom --no-owner --no-privileges --file="$TMP_FILE"

# 校验：能列出归档目录才认为备份有效，避免把损坏文件当备份
pg_restore --list "$TMP_FILE" > /dev/null

gzip -9 --stdout "$TMP_FILE" > "$OUT_FILE"
rm -f "$TMP_FILE"
echo "[backup] ok: $(du -h "$OUT_FILE" | cut -f1)"

# 清理超期备份
find "$BACKUP_DIR" -name 'restaurant-*.dump.gz' -type f -mtime "+$KEEP_DAYS" -print -delete || true
echo "[backup] done $(date '+%F %T')"