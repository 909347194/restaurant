#!/usr/bin/env bash
# 餐饮系统 · PostgreSQL 备份恢复
#
# 用法：
#   DATABASE_URL=postgres://restaurant:restaurant@127.0.0.1:5432/restaurant \
#   ./scripts/restore-db.sh /data/backup/restaurant/restaurant-20261227-030001.dump.gz
#
# 流程（默认不覆盖现有库）：
#   1. 把备份恢复到一个临时库（restaurant_restore_check），确认能读出表与数据量；
#   2. 若要正式替换，追加 --apply：先把现库改名成 restaurant_backup_<时间>，再把临时库改名回正式库。
#      （改名而不是删库，出错可以立刻改回去；确认无误后由人工删除旧库。）
#
# 说明：
#   - 恢复前请先停掉 API 进程（避免写入）；
#   - 备份为 pg_dump -Fc 格式，gsar/gzip 解压后交给 pg_restore；
#   - 需要 psql 能连到同实例的维护库（postgres），账号需有 CREATEDB 权限（默认 restaurant 账号已有）。
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "用法: $0 <备份文件.dump.gz> [--apply]" >&2
  exit 1
fi

DUMP_FILE="$1"
APPLY=0
[ "${2:-}" = "--apply" ] && APPLY=1

DATABASE_URL="${DATABASE_URL:-postgres://restaurant:restaurant@127.0.0.1:5432/restaurant}"
# 从连接串里拆出机器与账号，维护库固定用 postgres
BASE_URL="${DATABASE_URL%/*}"
MAINT_URL="$BASE_URL/postgres"
DB_NAME="${DATABASE_URL##*/}"
STAMP="$(date +%Y%m%d%H%M%S)"
TMP_DB="${DB_NAME}_restore_check_${STAMP}"
OLD_DB="${DB_NAME}_backup_${STAMP}"

[ -f "$DUMP_FILE" ] || { echo "备份文件不存在: $DUMP_FILE" >&2; exit 1; }

echo "[restore] 1/4 建临时库 $TMP_DB"
psql "$MAINT_URL" -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"$TMP_DB\";"

echo "[restore] 2/4 解压并导入 $DUMP_FILE"
TMP_GUNZIP="$(mktemp)"
trap 'rm -f "$TMP_GUNZIP"' EXIT
gzip -dc "$DUMP_FILE" > "$TMP_GUNZIP"
pg_restore --dbname="${BASE_URL}/${TMP_DB}" --no-owner --no-privileges --exit-on-error "$TMP_GUNZIP"

echo "[restore] 3/4 校验：表数量与前 5 张表行数"
psql "${BASE_URL}/${TMP_DB}" -t -c "select 'tables=' || count(*) from information_schema.tables where table_schema='public';"
psql "${BASE_URL}/${TMP_DB}" -t -c "select 'orders=' || count(*) from orders;" 2>/dev/null || true
psql "${BASE_URL}/${TMP_DB}" -t -c "select 'payables=' || count(*) from payables;" 2>/dev/null || true

if [ "$APPLY" -ne 1 ]; then
  echo "[restore] 校验库保留在 $TMP_DB（未替换正式库）。确认无误后可加 --apply 正式切换，或手工 drop。"
  exit 0
fi

echo "[restore] 4/4 切换：$DB_NAME -> $OLD_DB，$TMP_DB -> $DB_NAME"
psql "$MAINT_URL" -v ON_ERROR_STOP=1 -q -c "ALTER DATABASE \"$DB_NAME\" RENAME TO \"$OLD_DB\";"
psql "$MAINT_URL" -v ON_ERROR_STOP=1 -q -c "ALTER DATABASE \"$TMP_DB\" RENAME TO \"$DB_NAME\";"
echo "[restore] 已切换。原库改名保留为 $OLD_DB，确认业务正常后可删除："
echo "  psql '$MAINT_URL' -c 'DROP DATABASE \"$OLD_DB\";'"
echo "[restore] 提醒：重启 API 进程，清一次 Redis 缓存（RBAC 版本号等），再抽查首页与报表。"