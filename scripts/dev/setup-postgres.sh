#!/usr/bin/env bash
# 本地/沙箱环境一键补齐 PostgreSQL + PostGIS + pgvector + Redis（后端开发与集成测试的前置）。
#
# 版本口径（以 Ubuntu 官方源为准，稳定且有安全更新，不追刚发布的大版本）：
#   Ubuntu 24.04 noble：PostgreSQL 16.x / PostGIS 3.4.x / pgvector 0.6.x / Redis 7.0.x
#   Ubuntu 22.04 jammy ：PostgreSQL 14.x / PostGIS 3.2.x / Redis 6.0.x（jammy 源无 pgvector 包，需源码编译或升 24.04）
#
# 为什么需要它：本项目的集成测试跑在真实 PostgreSQL 上（global-setup 会自己跑迁移 + seedRbacConfig），
# 而开发用的云 VM 是无状态容器，重启后 apt 层与 /var/lib/postgresql 会被清空、apt 源也会回到
# 官方的 archive.ubuntu.com（在本网络下不可达，apt-get update 会挂住）。踩过的坑都在下面按顺序处理了。
#
# 用法：bash scripts/dev/setup-postgres.sh          # 幂等，可重复执行
#       bash scripts/dev/setup-postgres.sh --skip-apt  # 系统包已装好、只想起集群 + 建角色/库/扩展
# 可用环境变量覆盖：PG_VERSION / DB_USER / DB_PASSWORD / MIRROR
set -euo pipefail

DB_USER="${DB_USER:-restaurant}"
DB_PASSWORD="${DB_PASSWORD:-restaurant}"
MIRROR="${MIRROR:-https://mirrors.huaweicloud.com/ubuntu/}"  # tuna/aliyun 在部分出口 IP 会 403 或限速，默认华为云
DATABASES=("restaurant" "restaurant_test")

as_root() {
  # 沙箱里 sudo 是 NOPASSWD，但必须显式 -n 且不要用 setsid 包一层（后台 sudo 会丢掉提权后的身份，
  # 表现为 "Could not open lock file /var/lib/dpkg/lock-frontend ... are you root?"）。
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo -n "$@"; fi
}

# 以 postgres 超级用户执行（root 直接 runuser，普通用户走 sudo -u）
as_pg() {
  if [ "$(id -u)" -eq 0 ]; then runuser -u postgres -- "$@"; else sudo -n -u postgres -- "$@"; fi
}

step() { printf '\n=== %s ===\n' "$1"; }

# 发行版代号（noble / jammy）与默认 PG 大版本
CODENAME="$(. /etc/os-release && echo "${VERSION_CODENAME:-jammy}")"
case "$CODENAME" in
  noble) DEFAULT_PG=16 ;;
  *)     DEFAULT_PG=14 ;;
esac
# 已有集群则沿用已装版本，否则用发行版默认
PG_VERSION="${PG_VERSION:-$(ls /usr/lib/postgresql 2>/dev/null | sort -n | tail -1 || true)}"
PG_VERSION="${PG_VERSION:-$DEFAULT_PG}"

if [ "${1:-}" != "--skip-apt" ]; then
  step "1/4 apt 源换国内镜像（archive.ubuntu.com 在本网络不可达）"
  if ! curl -s -o /dev/null --max-time 6 "http://archive.ubuntu.com/ubuntu/dists/${CODENAME}/Release"; then
    for f in /etc/apt/sources.list /etc/apt/sources.list.d/*.sources; do
      [ -f "$f" ] || continue
      as_root cp -n "$f" "${f}.bak.$(date +%s)" || true
      # 不只换官方源：上一次运行留下的 tuna 等国内源也可能失效（403），统一改写为当前 MIRROR
      as_root sed -i -E \
        -e "s#https?://(archive\.ubuntu\.com|security\.ubuntu\.com|cn\.archive\.ubuntu\.com|mirrors\.tuna\.tsinghua\.edu\.cn|mirrors\.aliyun\.com|mirrors\.huaweicloud\.com|mirrors\.ustc\.edu\.cn|mirrors\.cloud\.tencent\.com|mirrors\.163\.com)/ubuntu/?#${MIRROR}#g" \
        "$f"
    done
    echo "已切换为 ${MIRROR}"
  else
    echo "官方源可达，保持不动"
  fi

  step "2/4 安装 postgresql-${PG_VERSION} + PostGIS + pgvector + Redis"
  as_root env DEBIAN_FRONTEND=noninteractive apt-get update -y
  # PostGIS：考勤围栏 geography/geometry + GIST 索引；pgvector：向量列/相似度检索
  PKGS=(postgresql postgresql-contrib redis-server "postgresql-${PG_VERSION}-postgis-3")
  if apt-cache show "postgresql-${PG_VERSION}-pgvector" >/dev/null 2>&1; then
    PKGS+=("postgresql-${PG_VERSION}-pgvector")
  else
    echo "⚠ 当前源无 postgresql-${PG_VERSION}-pgvector（jammy 需源码编译 pgvector，或改用 Ubuntu 24.04）"
  fi
  as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y "${PKGS[@]}"
fi

step "3/4 启动集群与 Redis（policy-rc.d 会拒绝安装时自启，必须手动起）"
if ! as_root pg_lsclusters | awk -v v="$PG_VERSION" '$1==v && $4=="online"{found=1} END{exit !found}'; then
  as_root pg_ctlcluster "$PG_VERSION" main start
fi
as_root pg_lsclusters
if command -v redis-server >/dev/null 2>&1 && ! redis-cli ping >/dev/null 2>&1; then
  as_root redis-server --daemonize yes --port 6379
  sleep 1
fi
command -v redis-cli >/dev/null 2>&1 && echo "redis: $(redis-cli ping 2>/dev/null || echo '未启动（可降级，不影响测试）')"

step "4/4 建角色、两个库与扩展（角色需要 SUPERUSER：迁移里要 CREATE EXTENSION postgis）"
as_pg psql -tAc "select 1 from pg_roles where rolname='${DB_USER}'" | grep -q 1 \
  || as_pg psql -c "create role ${DB_USER} login password '${DB_PASSWORD}' superuser;"
for db in "${DATABASES[@]}"; do
  as_pg psql -tAc "select 1 from pg_database where datname='${db}'" | grep -q 1 \
    || as_pg createdb -O "${DB_USER}" "${db}"
  PGPASSWORD="${DB_PASSWORD}" psql -h 127.0.0.1 -U "${DB_USER}" -d "${db}" -q -c \
    "CREATE EXTENSION IF NOT EXISTS postgis; CREATE EXTENSION IF NOT EXISTS vector;" 2>/dev/null \
    || PGPASSWORD="${DB_PASSWORD}" psql -h 127.0.0.1 -U "${DB_USER}" -d "${db}" -q -c \
    "CREATE EXTENSION IF NOT EXISTS postgis;" || true
done

echo
echo "=== 版本自检 ==="
PGPASSWORD="${DB_PASSWORD}" psql -h 127.0.0.1 -U "${DB_USER}" -d restaurant_test -tAc \
  "select 'PostgreSQL ' || current_setting('server_version') || ' / PostGIS ' || (select extversion from pg_extension where extname='postgis') || ' / pgvector ' || coalesce((select extversion from pg_extension where extname='vector'),'未装');"
command -v redis-server >/dev/null 2>&1 && echo "Redis $(redis-server --version | awk '{print $3}' | cut -d= -f2)"

cat <<EOF

完成。跑测试：
  cd apps/api && npx -y pnpm@12.16.1 exec vitest run
注意：fileParallelism=false（共用同一个测试库，必须串行）；global-setup 会自动迁移 + seedRbacConfig。
EOF
