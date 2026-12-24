#!/usr/bin/env bash
# 本地开发环境一键拉起（无 Docker 的 Ubuntu 22.04 云主机 / 裸机通用）。
#
# 做四件事，全部幂等，可反复执行：
#   1) 装并启动 PostgreSQL 14 + PostGIS 与 Redis（缺了才装）
#   2) 建角色 / 开发库 / 测试库 / 扩展（postgis、uuid-ossp、pg_trgm）
#   3) 装依赖（node_modules 缺失时才装）
#   4) 跑迁移 0001→NNNN + 种子（超管 / 总部根节点 / RBAC 默认授权）
#
# 用法：
#   bash scripts/dev-bootstrap.sh          # 全量
#   SKIP_INSTALL=1 bash scripts/dev-bootstrap.sh   # 只起服务与库
#
# 注意：
# - 需要 sudo 权限（apt-get / service / createdb）。
# - 种子超管首次登录必须改密，否则除 /auth/* 外接口一律 403（错误码 40301）。
# - API 启动务必带 NODE_OPTIONS="--unhandled-rejections=warn"，
#   否则限流 Redis store 的启动期竞态会以 unhandled rejection 打死进程（已知缺陷 P1）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DB_NAME="${DB_NAME:-restaurant}"
DB_TEST_NAME="${DB_TEST_NAME:-restaurant_test}"
DB_USER="${DB_USER:-restaurant}"
DB_PASS="${DB_PASS:-restaurant}"
PG_HOST="${PG_HOST:-127.0.0.1}"
PG_PORT="${PG_PORT:-5432}"

log() { printf '\033[36m[bootstrap]\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[bootstrap]\033[0m %s\n' "$*"; }

# ---------- 1. 依赖服务 ----------
need_pg=0
command -v psql >/dev/null 2>&1 || need_pg=1
[ -d /usr/lib/postgresql ] || need_pg=1
need_redis=0
command -v redis-server >/dev/null 2>&1 || need_redis=1

if [ "$need_pg" = 1 ] || [ "$need_redis" = 1 ]; then
  log "安装 PostgreSQL 14 + PostGIS 与 Redis（首次约 2-4 分钟）"
  sudo apt-get update -qq
  pkgs=()
  [ "$need_pg" = 1 ] && pkgs+=(postgresql-14-postgis-3 postgresql-client-14)
  [ "$need_redis" = 1 ] && pkgs+=(redis-server)
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${pkgs[@]}"
else
  log "PostgreSQL / Redis 已安装，跳过 apt"
fi

log "启动服务"
sudo service postgresql start >/dev/null 2>&1 || true
sudo service redis-server start >/dev/null 2>&1 || true
redis-cli ping >/dev/null 2>&1 || { warn "Redis 未就绪"; exit 1; }

# ---------- 2. 角色 / 库 / 扩展 ----------
log "准备角色与数据库"
if ! sudo -u postgres psql -tAc "select 1 from pg_roles where rolname='${DB_USER}'" | grep -q 1; then
  sudo -u postgres psql -c "CREATE ROLE ${DB_USER} LOGIN PASSWORD '${DB_PASS}' SUPERUSER;"
fi
for db in "$DB_NAME" "$DB_TEST_NAME"; do
  if ! sudo -u postgres psql -tAc "select 1 from pg_database where datname='${db}'" | grep -q 1; then
    sudo -u postgres createdb -O "$DB_USER" "$db"
    log "已创建数据库 $db"
  fi
  sudo -u postgres psql -d "$db" -v ON_ERROR_STOP=1 -q -c \
    'CREATE EXTENSION IF NOT EXISTS postgis; CREATE EXTENSION IF NOT EXISTS "uuid-ossp"; CREATE EXTENSION IF NOT EXISTS pg_trgm;'
done

# ---------- 3. 依赖 ----------
if [ "${SKIP_INSTALL:-0}" != 1 ] && [ ! -d "$ROOT/node_modules/.pnpm" ]; then
  log "安装 pnpm 依赖（首次约 10-15 分钟，请勿中途打断）"
  ( cd "$ROOT" && pnpm install --frozen-lockfile )
fi

# ---------- 4. 迁移 + 种子 ----------
log "执行数据库迁移"
( cd "$ROOT" && NODE_OPTIONS="--unhandled-rejections=warn" NODE_ENV=development \
    pnpm --filter @restaurant/api db:migrate )

log "执行种子"
( cd "$ROOT" && NODE_OPTIONS="--unhandled-rejections=warn" NODE_ENV=development \
    pnpm --filter @restaurant/api db:seed )

cat <<'TIP'

──────────────────────────────────────────────────────────────
环境就绪。下一步：

  # 起 API（必须带 NODE_OPTIONS，见脚本头注释）
  NODE_OPTIONS="--unhandled-rejections=warn" NODE_ENV=development PORT=3000 \
    pnpm --filter @restaurant/api dev

  # 健康检查
  curl -s http://127.0.0.1:3000/health/ready

  # 前端（各自终端）
  pnpm --filter @restaurant/web-management dev    # 管理端 5173
  pnpm --filter @restaurant/web-consumer dev      # 顾客 H5 5175

  种子超管：工号 10000000001 / 密码 Admin@123456（首登必须改密）
──────────────────────────────────────────────────────────────
TIP
