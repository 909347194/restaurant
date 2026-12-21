#!/usr/bin/env bash
# 本地/沙箱环境一键补齐 PostgreSQL + PostGIS（后端集成测试的唯一前置）。
#
# 为什么需要它：本项目的集成测试跑在真实 PostgreSQL 上（global-setup 会自己跑迁移 + seedRbacConfig），
# 而开发用的云 VM 是无状态容器，重启后 apt 层与 /var/lib/postgresql 会被清空、apt 源也会回到
# 官方的 archive.ubuntu.com（在本网络下不可达，apt-get update 会挂住）。踩过的坑都在下面按顺序处理了。
#
# 用法：bash scripts/dev/setup-postgres.sh          # 幂等，可重复执行
#       bash scripts/dev/setup-postgres.sh --skip-apt  # 系统包已装好、只想建角色和库
#
# 装完后的连接串（与 apps/api/vitest.config.ts 的默认 TEST_DATABASE_URL 一致）：
#   postgres://restaurant:restaurant@127.0.0.1:5432/restaurant_test
set -euo pipefail

DB_USER="${DB_USER:-restaurant}"
DB_PASSWORD="${DB_PASSWORD:-restaurant}"
DB_NAME="${DB_NAME:-restaurant_test}"
MIRROR="${MIRROR:-https://mirrors.tuna.tsinghua.edu.cn/ubuntu/}"
PG_VERSION="${PG_VERSION:-14}"

as_root() {
  # 沙箱里 sudo 是 NOPASSWD，但必须显式 -n 且不要用 setsid 包一层（后台 sudo 会丢掉提权后的身份，
  # 表现为 "Could not open lock file /var/lib/dpkg/lock-frontend ... are you root?"）。
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo -n "$@"; fi
}

step() { printf '\n=== %s ===\n' "$1"; }

if [ "${1:-}" != "--skip-apt" ]; then
  step "1/4 apt 源换国内镜像（archive.ubuntu.com 在本网络不可达）"
  if ! curl -s -o /dev/null --max-time 6 "http://archive.ubuntu.com/ubuntu/dists/jammy/Release"; then
    as_root cp -n /etc/apt/sources.list "/etc/apt/sources.list.bak.$(date +%s)" || true
    as_root sed -i \
      -e "s|http://archive.ubuntu.com/ubuntu/|${MIRROR}|g" \
      -e "s|http://security.ubuntu.com/ubuntu/|${MIRROR}|g" \
      /etc/apt/sources.list
    echo "已切换为 ${MIRROR}"
  else
    echo "官方源可达，保持不动"
  fi

  step "2/4 安装 postgresql-${PG_VERSION} + PostGIS（考勤围栏用到 geography/geometry 与 GIST 索引）"
  as_root env DEBIAN_FRONTEND=noninteractive apt-get update -y
  as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y \
    postgresql postgresql-contrib "postgresql-${PG_VERSION}-postgis-3"
fi

step "3/4 启动集群（policy-rc.d 会拒绝安装时自启，必须手动起）"
if ! as_root pg_lsclusters | awk -v v="$PG_VERSION" '$1==v && $4=="online"{found=1} END{exit !found}'; then
  as_root pg_ctlcluster "$PG_VERSION" main start
fi
as_root pg_lsclusters

step "4/4 建角色与测试库（角色需要 SUPERUSER：迁移里要 CREATE EXTENSION postgis）"
as_root -u postgres psql -tAc "select 1 from pg_roles where rolname='${DB_USER}'" | grep -q 1 \
  || as_root -u postgres psql -c "create role ${DB_USER} login password '${DB_PASSWORD}' superuser;"
as_root -u postgres psql -tAc "select 1 from pg_database where datname='${DB_NAME}'" | grep -q 1 \
  || as_root -u postgres createdb -O "${DB_USER}" "${DB_NAME}"

PGPASSWORD="${DB_PASSWORD}" psql -h 127.0.0.1 -U "${DB_USER}" -d "${DB_NAME}" -tAc "select 'ready: ' || version();"

cat <<EOF

完成。跑测试：
  cd apps/api && npx -y pnpm@12.16.1 exec vitest run
注意：fileParallelism=false（共用同一个测试库，必须串行）；global-setup 会自动迁移 + seedRbacConfig。
EOF
