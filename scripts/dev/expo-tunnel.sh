#!/usr/bin/env bash
# 云主机真机调试：一条命令拉起「API / web-consumer(H5) / Metro + pinggy 隧道 + exp:// 二维码」。
#
# 用法（在仓库任意位置执行）：
#   bash scripts/dev/expo-tunnel.sh              # 拉起/刷新全部链路 + 生成二维码（默认复用 Metro 缓存，约 15~40 秒）
#   bash scripts/dev/expo-tunnel.sh --clear      # 强制清 Metro 缓存重建（改了依赖/原生模块/expo 配置结构时用，约 2~3 分钟）
#   bash scripts/dev/expo-tunnel.sh --metro-only # 只重启 Metro（改了移动端代码要看效果时用）：沿用现有三条隧道，exp:// 与二维码不变
#   bash scripts/dev/expo-tunnel.sh --status     # 查看当前链路状态、URL 与隧道剩余时间
#   bash scripts/dev/expo-tunnel.sh --stop       # 停掉隧道、Metro 与 8083 代理（不动 API / H5）
# 可选：--qr-out <path>（默认写到仓库上一级目录的 expo-go-qr.png）
#       --no-demo（容器重置后不自动补演示数据，只留一个超管）
# 环境变量：H5_MODE=preview（默认，vite build 后 vite preview：WebView 首屏只拉一个打包 JS，真机快）
#           H5_MODE=dev（Vite 开发服务器：改 H5 代码要热更时用，但经隧道首屏 80+ 个模块、5MB+，真机慢）
#
# 约定：
#   - 真机 Expo Go（应用商店版）= SDK 58；
#   - pinggy 免费档：一条 ssh 只转发一个端口、60 分钟过期，所以需要三条隧道（API 3000 / H5 5175 / Metro 8083 代理）；
#   - 隧道地址每次都会变；App 的 API/Socket/H5 地址来自清单 extra（app.config.ts 读环境变量），
#     所以刷新隧道必须重启 Metro，但**不需要 --clear**（业务代码不直接内联 EXPO_PUBLIC_*，缓存可复用）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STATE_DIR="${EXPO_TUNNEL_STATE_DIR:-/tmp/dev}"
mkdir -p "$STATE_DIR"

API_PORT=3000
H5_PORT=5175
H5_MODE="${H5_MODE:-preview}"
METRO_PORT=8082
PROXY_PORT=8083
PINGGY_EXPIRE_MINUTES=60
QR_OUT="$(cd "$ROOT/.." && pwd)/expo-go-qr.png"

MODE="up"
CLEAR=0
DEMO_SEED=1
METRO_ONLY="${METRO_ONLY:-0}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --clear) CLEAR=1 ;;
    --metro-only) METRO_ONLY=1 ;;
    --no-demo) DEMO_SEED=0 ;;
    --stop) MODE="stop" ;;
    --status) MODE="status" ;;
    --qr-out) QR_OUT="${2:?--qr-out 需要路径}"; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "未知参数：$1（-h 查看用法）" >&2; exit 2 ;;
  esac
  shift
done

# 带耗时前缀：慢的时候一眼看出卡在哪一步（+0s 起算）
T0=$SECONDS
log() { printf '\033[36m[tunnel +%ss]\033[0m %s\n' "$(( SECONDS - T0 ))" "$*"; }
warn() { printf '\033[33m[tunnel][warn]\033[0m %s\n' "$*" >&2; }
die() { printf '\033[31m[tunnel][error]\033[0m %s\n' "$*" >&2; exit 1; }

# 后台拉起常驻进程的统一入口。
# 三件事必须同时做到，少一件就会出之前那两个 bug：
#   ① setsid：新会话 + 新进程组，--stop 时能按进程组一次杀干净（pnpm 会再 fork 出 tsx/vite 子进程）；
#   ② </dev/null >log 2>&1：把 stdin/stdout/stderr 全部换掉，子进程不再继承父 shell 的 stdout 管道
#      —— 否则 `bash expo-tunnel.sh | tail` 这种调用会被子进程一直占着 fd，脚本跑完了也不返回；
#   ③ 在「外层 shell」里记 $!：之前写在 `( cd && nohup … & echo $! )` 的子 shell 里，$! 拿到的不是真实子进程，
#      h5.pid 曾被写成脚本自身 PID，--stop 可能把自己杀掉。
launch_daemon() { # launch_daemon <pidfile> <logfile> <workdir> <cmd...>
  local pidfile="$1" logfile="$2" workdir="$3"
  shift 3
  ( cd "$workdir" && exec setsid "$@" </dev/null >"$logfile" 2>&1 ) &
  local pid=$!
  echo "$pid" > "$pidfile"
  echo "$pid"
}

http_code() { # http_code <url> [timeout_seconds]；curl 超时/断流一律记为 000（不能只看 -w 打印的状态码）
  local out rc
  out="$(curl -s -o /dev/null -m "${2:-4}" -w '%{http_code}' "$1" 2>/dev/null)"
  rc=$?
  if [[ $rc -ne 0 ]]; then echo "000"; else echo "${out:-000}"; fi
}

wait_http() { # wait_http <url> <seconds> <expected_code> <label>
  local url="$1" limit="$2" expect="$3" label="$4" i=0 code=""
  while (( i < limit )); do
    code="$(http_code "$url" 8)"
    [[ "$code" == "$expect" ]] && return 0
    sleep 2
    i=$((i + 2))
  done
  warn "等待 ${label} 超时（最后一次 HTTP=${code:-无响应}，url=${url}）"
  return 1
}

# Metro（SDK 58）的 /status 是分块响应且不主动结束（curl 会卡到超时），不能当健康检查。
# 用「经 8083 代理取 Android 清单并拿到 runtimeVersion」作为整条链路的就绪判据。
wait_manifest() { # wait_manifest <total_seconds> <per_try_timeout_seconds>
  # 按「总时长」等，不按「次数」等：Metro 冷启动那几十秒 8082 还没监听，curl 会立刻 connection refused，
  # 按次数等的话 8 次 × 2 秒 = 16 秒就放弃了（之前就是这个坑：脚本报「Metro 长时间未响应」时它其实 20 秒后就起来了）。
  local total="$1"
  local per_try="${2:-90}"
  local deadline=$(( SECONDS + total ))
  local f="$STATE_DIR/manifest.json"
  while (( SECONDS < deadline )); do
    # 单次 curl 超时要给足（冷启动首次清单可能要 60~120 秒），中途掐断反而会反复重来
    if curl -s -m "$per_try" -H "expo-platform: android" -H "expo-protocol-version: 1" \
        -H "Accept: application/expo+json,application/json" \
        -o "$f" "http://127.0.0.1:${PROXY_PORT}/" && grep -q 'runtimeVersion' "$f"; then
      return 0
    fi
    sleep 2
  done
  return 1
}

port_listening() { # port_listening <port>
  ss -ltn 2>/dev/null | awk -v p=":${1}$" '$4 ~ p {found=1} END {exit found ? 0 : 1}'
}

kill_pidfile() {
  local f="$1"
  [[ -f "$f" ]] || return 0
  local pid pgid
  pid="$(cat "$f" 2>/dev/null || true)"
  if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
    # setsid 起的进程是进程组组长（pgid == pid）：按组杀能连带 pnpm fork 出的 tsx/vite/expo 子进程，
    # 否则只杀父进程会留下占着端口的孤儿。不是组长的老进程退回单杀。
    pgid="$(ps -o pgid= -p "$pid" 2>/dev/null | tr -d '[:space:]' || true)"
    if [[ "$pgid" == "$pid" ]]; then
      kill -- "-$pid" 2>/dev/null || true
      sleep 1
      kill -9 -- "-$pid" 2>/dev/null || true
    else
      kill "$pid" 2>/dev/null || true
    fi
  fi
  rm -f "$f"
}

kill_port_listener() { # 杀占用某端口的进程（仅本机开发端口，避免残留进程卡死）
  local port="$1"
  local pids
  pids="$(ss -ltnp 2>/dev/null | awk -v p=":${port}$" '$4 ~ p {print $0}' | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u || true)"
  [[ -z "$pids" ]] && return 0
  # shellcheck disable=SC2086
  kill $pids 2>/dev/null || true
  sleep 1
  # shellcheck disable=SC2086
  kill -9 $pids 2>/dev/null || true
}

tunnel_url() { # 从 pinggy 日志里取公网 URL（优先 *.free.pinggy.net）
  local log="$1"
  [[ -f "$log" ]] || return 0
  tr '\r' '\n' < "$log" | grep -Eo 'https://[a-z0-9.-]+\.free\.pinggy\.net' | head -n1 || true
}

show_status() {
  echo "—— 服务 ——"
  printf 'PostgreSQL 5432: %s\n' "$(port_listening 5432 && echo 监听中 || echo 未监听)"
  printf 'API     3000: HTTP %s (pid %s)\n' "$(http_code "http://127.0.0.1:${API_PORT}/health/live")" "$(cat "$STATE_DIR/api.pid" 2>/dev/null || echo ?)"
  printf 'H5      5175: HTTP %s (pid %s)\n' "$(http_code "http://127.0.0.1:${H5_PORT}/")" "$(cat "$STATE_DIR/h5.pid" 2>/dev/null || echo ?)"
  printf 'Metro   8082: %s (pid %s)\n' "$(port_listening "$METRO_PORT" && echo 监听中 || echo 未监听)" "$(cat "$STATE_DIR/metro.pid" 2>/dev/null || echo ?)"
  printf 'Proxy   8083: %s (pid %s)\n' "$(port_listening "$PROXY_PORT" && echo 监听中 || echo 未监听)" "$(cat "$STATE_DIR/metro-proxy.pid" 2>/dev/null || echo ?)"
  printf '链路自检    : %s\n' "$(wait_manifest 20 20 && echo '清单可获取（Metro+代理正常）' || echo '清单不可用（Metro 可能仍在冷启动）')"
  echo "—— 隧道 ——"
  local name port
  for name in api h5 metro; do
    case "$name" in api) port=$API_PORT ;; h5) port=$H5_PORT ;; metro) port=$PROXY_PORT ;; esac
    local log="$STATE_DIR/tunnel-${name}.log" url pid alive expire
    url="$(tunnel_url "$log")"
    pid="$(cat "$STATE_DIR/tunnel-${name}.pid" 2>/dev/null || true)"
    alive="已断开"
    [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null && alive="进程存活"
    expire="?"
    [[ -f "$log" ]] && expire="$(date -d "@$(( $(stat -c %Y "$log") + PINGGY_EXPIRE_MINUTES * 60 ))" '+%H:%M' 2>/dev/null || echo '?')"
    printf '%-6s -> %-5s %s  [%s，约 %s 过期]\n' "$name" "$port" "${url:-（无 URL）}" "$alive" "$expire"
  done
  local metro_url exp_url
  metro_url="$(tunnel_url "$STATE_DIR/tunnel-metro.log")"
  exp_url="exp://${metro_url#https://}"
  echo "—— 真机 ——"
  echo "Expo Go 输入：$exp_url"
  [[ -f "$QR_OUT" ]] && echo "二维码：$QR_OUT" || echo "二维码：未生成"
}

# 用当前 API_TUNNEL / H5_TUNNEL / METRO_TUNNEL 重启 Metro（默认复用缓存，CLEAR=1 才 --clear）。
# 隧道地址通过环境变量注入清单 extra（app.config.ts 读取），所以换隧道必须重启 Metro，但不需要 --clear。
restart_metro() {
  log "停止旧 Metro 并启动（API=${API_TUNNEL} / H5=${H5_TUNNEL} / Metro=${METRO_TUNNEL}）…"
  if [[ -f "$STATE_DIR/metro.pid" ]]; then kill_pidfile "$STATE_DIR/metro.pid"; fi
  pkill -f "expo start --port ${METRO_PORT}" 2>/dev/null || true
  kill_port_listener "$METRO_PORT"
  local clear_arg=""
  if (( CLEAR == 1 )); then clear_arg="--clear"; fi
  # shellcheck disable=SC2086
  launch_daemon "$STATE_DIR/metro.pid" "$STATE_DIR/expo.log" "$ROOT/apps/mobile-app" \
    env \
    CI=1 \
    NODE_OPTIONS="${METRO_NODE_OPTIONS:---max-old-space-size=2560}" \
    APP_VARIANT=development \
    EXPO_NO_TELEMETRY=1 \
    EXPO_PUBLIC_API_URL="${API_TUNNEL}/api/v1" \
    EXPO_PUBLIC_SOCKET_URL="${API_TUNNEL}" \
    EXPO_PUBLIC_CONSUMER_APP_URL="${H5_TUNNEL}" \
    EXPO_PACKAGER_PROXY_URL="${METRO_TUNNEL}" \
    npx expo start --port "$METRO_PORT" $clear_arg >/dev/null
}

# 清单就绪后的收尾：校验注入地址 → 后台预热 Android bundle。
verify_manifest_and_prewarm() { # verify_manifest_and_prewarm <manifest_ok 变量名>
  local __okvar="$1" manifest_file="$STATE_DIR/manifest.json" ok=0 attempt bundle_path
  log "校验 Expo 清单注入的地址 …"
  for attempt in 1 2 3; do
    if grep -q "${API_TUNNEL#https://}" "$manifest_file" && grep -q "${H5_TUNNEL#https://}" "$manifest_file"; then
      ok=1
      break
    fi
    curl -s -m 60 -H "expo-platform: android" -H "expo-protocol-version: 1" \
      -H "Accept: application/expo+json,application/json" \
      -o "$manifest_file" "http://127.0.0.1:${PROXY_PORT}/" || true
    sleep 2
  done
  (( ok == 1 )) || warn "清单校验未通过（Metro 仍指向旧隧道，可执行 --status 复查或重跑本脚本）"
  if [[ "$ok" == "1" ]]; then
    bundle_path="$(python3 - "$manifest_file" <<'PY'
import json, sys
m = json.load(open(sys.argv[1]))
url = m.get("launchAsset", {}).get("url", "")
print("/" + url.split("/", 3)[3] if url.startswith("http") else "/" + url.lstrip("/"))
PY
)"
    if [[ -n "$bundle_path" && "$bundle_path" != "/" ]]; then
      launch_daemon "$STATE_DIR/prewarm.pid" "$STATE_DIR/prewarm.log" "$ROOT" \
        curl -s -m 560 --compressed -o /dev/null \
        -w 'prewarm: %{http_code} %{time_total}s size=%{size_download}\n' \
        "http://127.0.0.1:${PROXY_PORT}${bundle_path}" >/dev/null
      log "已在后台预热 Android bundle（日志：$STATE_DIR/prewarm.log）"
    fi
  fi
  printf -v "$__okvar" '%s' "$ok"
}

stop_all() {
  log "停止 Metro / 8083 代理 / 三条隧道 …"
  if [[ -f "$STATE_DIR/metro.pid" ]]; then kill_pidfile "$STATE_DIR/metro.pid"; fi
  pkill -f "expo start --port ${METRO_PORT}" 2>/dev/null || true
  kill_pidfile "$STATE_DIR/metro-proxy.pid"
  local name
  for name in api h5 metro; do kill_pidfile "$STATE_DIR/tunnel-${name}.pid"; done
  # 清掉可能残留的 pinggy ssh（按隧道日志文件名无关，仅匹配本地转发目标）
  pkill -f "a\.pinggy\.io" 2>/dev/null || true
  kill_port_listener "$PROXY_PORT"
  log "已停止。"
}

if [[ "$MODE" == "status" ]]; then
  show_status
  exit 0
fi
if [[ "$MODE" == "stop" ]]; then
  stop_all
  exit 0
fi

# --metro-only：改完移动端代码只想看效果时用（不碰数据库/API/H5/隧道/二维码）。
# 复用现有三条隧道地址 → exp:// 与二维码都不变，只需重打一次 bundle（冷构建约 3~6 分钟）。
if (( METRO_ONLY == 1 )); then
  API_TUNNEL="$(tunnel_url "$STATE_DIR/tunnel-api.log")"
  H5_TUNNEL="$(tunnel_url "$STATE_DIR/tunnel-h5.log")"
  METRO_TUNNEL="$(tunnel_url "$STATE_DIR/tunnel-metro.log")"
  [[ -n "$API_TUNNEL" && -n "$H5_TUNNEL" && -n "$METRO_TUNNEL" ]] \
    || die "缺少现成隧道地址（先跑一次完整脚本：bash scripts/dev/expo-tunnel.sh）"
  port_listening "$PROXY_PORT" || die "8083 代理未运行（先跑一次完整脚本）"
  log "只重启 Metro，沿用现有隧道（exp://${METRO_TUNNEL#https://}，二维码不变）"
  restart_metro
  log "等待 Metro 首次响应清单（云主机冷启动约 1~5 分钟，最长等 10 分钟）…"
  wait_manifest 600 90 || { tr '\r' '\n' < "$STATE_DIR/expo.log" | tail -10 >&2; die "Metro 长时间未响应清单，请看 $STATE_DIR/expo.log"; }
  manifest_ok=0
  verify_manifest_and_prewarm manifest_ok
  echo
  echo "==================== Metro 已重启（隧道未变） ===================="
  printf '  Expo Go 输入  : exp://%s\n' "${METRO_TUNNEL#https://}"
  printf '  二维码        : %s（无需重扫）\n' "$QR_OUT"
  exit 0
fi

# ─────────────────────────────────────────────────────────────
# 0. 前置自检
# ─────────────────────────────────────────────────────────────
command -v ssh >/dev/null || die "缺少 ssh 客户端"
command -v curl >/dev/null || die "缺少 curl"
command -v node >/dev/null || die "缺少 node"
python3 -c 'import qrcode' >/dev/null 2>&1 || die "缺少 python 二维码库：pip install 'qrcode[pil]'"

# 云 VM 是无状态容器：重启后 apt 层（PostgreSQL/PostGIS/Redis）与数据库都会丢，
# 只有 /home 下的仓库保留。发现 5432 没监听就整套重装 + 迁移 + 种子。
FRESH_DB=0
DB_READY=0
if ! port_listening 5432; then
  FRESH_DB=1
  log "PostgreSQL 未监听 5432（无状态容器重启会清空数据库层），执行 setup-postgres.sh …"
  bash "$ROOT/scripts/dev/setup-postgres.sh"
fi

# ─────────────────────────────────────────────────────────────
# 1. 保证数据库结构 + API(3000) + H5(5175) 在线
# ─────────────────────────────────────────────────────────────
if [[ "$(http_code "http://127.0.0.1:${API_PORT}/health/live")" != "200" ]]; then
  # 迁移幂等、种子只在缺失时创建，重复执行安全；覆盖「容器重启后 DB 被清空但 5432 已就绪」的情况
  if (( DB_READY == 0 )); then
    log "确保数据库结构就绪（迁移 + 种子）…"
    ( cd "$ROOT" && pnpm -F @restaurant/api run db:migrate && pnpm -F @restaurant/api run db:seed )
    # 无状态容器重启后库里只剩超管：自动补一份演示数据，App 才有门店/公告/群聊可看。
    # 判据是「门店数为 0」而不是无条件执行——避免把手工造的走查数据每次覆盖掉。
    if (( DEMO_SEED == 1 )); then
      db_url="${DATABASE_URL:-postgres://restaurant:restaurant@127.0.0.1:5432/restaurant}"
      store_count="$(psql "$db_url" -tAc 'select count(*) from stores' 2>/dev/null | tr -d '[:space:]')"
      if [[ "${store_count:-0}" == "0" ]]; then
        log "库里没有门店（容器重置后只会有超管），生成演示数据 …"
        ( cd "$ROOT" && pnpm -F @restaurant/api run db:seed:demo )
      fi
    fi
    DB_READY=1
  fi
  log "API 未在线，后台启动 api dev …"
  api_pid="$(launch_daemon "$STATE_DIR/api.pid" "$STATE_DIR/api.log" "$ROOT" pnpm -F @restaurant/api run dev)"
  log "API 已启动（pid ${api_pid}）"
  wait_http "http://127.0.0.1:${API_PORT}/health/live" 90 200 "API :${API_PORT}" || die "API 启动失败，见 $STATE_DIR/api.log"
fi
if [[ "$(http_code "http://127.0.0.1:${H5_PORT}/")" != "200" ]]; then
  if [[ "$H5_MODE" == "dev" ]]; then
    log "web-consumer 未在线，后台启动 h5 dev …"
    # Vite 默认拒绝未知 Host（隧道域名随机），放行 pinggy 域名后缀；/api 与 /socket.io 仍由 Vite 代理到本机 3000
    h5_pid="$(launch_daemon "$STATE_DIR/h5.pid" "$STATE_DIR/h5.log" "$ROOT" \
      env __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=".pinggy.net,.pinggy-free.link,localhost" \
      pnpm -F @restaurant/web-consumer run dev)"
  else
    # 真机默认：先构建（约 20 秒）再 vite preview。dev 模式首屏要经隧道拉 80+ 个 ESM 模块（5MB+、35 秒起），
    # 慢网下会超过换票 ticket 的 120 秒有效期，WebView 里表现就是「换票失败 / 一直转圈」。
    log "web-consumer 未在线，构建 H5 生产包（vite build）…"
    ( cd "$ROOT" && pnpm -F @restaurant/web-consumer run build ) > "$STATE_DIR/h5-build.log" 2>&1 \
      || die "H5 构建失败，见 $STATE_DIR/h5-build.log"
    log "H5 构建完成，后台启动 vite preview …"
    h5_pid="$(launch_daemon "$STATE_DIR/h5.pid" "$STATE_DIR/h5.log" "$ROOT" \
      env __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=".pinggy.net,.pinggy-free.link,localhost" \
      pnpm -F @restaurant/web-consumer run preview --port "$H5_PORT" --strictPort)"
  fi
  log "H5 已启动（pid ${h5_pid}，模式 ${H5_MODE}）"
  wait_http "http://127.0.0.1:${H5_PORT}/" 90 200 "H5 :${H5_PORT}" || die "H5 启动失败，见 $STATE_DIR/h5.log"
fi

# ─────────────────────────────────────────────────────────────
# 2. 清理旧的 pinggy 隧道与 8083 代理
#    pinggy 免费档同一出口 IP 同时只允许 3 条隧道：旧的不清干净，新连接会被直接断开
#    （kex_exchange_identification: Connection closed by remote host）。
#    旧代理进程可能因上游已死而卡住，统一杀掉重起。
# ─────────────────────────────────────────────────────────────
log "清理旧隧道与 8083 代理 …"
for f in "$STATE_DIR"/tunnel-*.pid; do [[ -e "$f" ]] && kill_pidfile "$f"; done
pkill -f "a\\.pinggy\\.io" 2>/dev/null || true
kill_pidfile "$STATE_DIR/metro-proxy.pid"
kill_port_listener "$PROXY_PORT"
sleep 2

log "重启 8083 头归一化代理 …"
launch_daemon "$STATE_DIR/metro-proxy.pid" "$STATE_DIR/metro-proxy.log" "$ROOT" \
  node "$ROOT/scripts/dev/metro-proxy.cjs" >/dev/null
sleep 1
port_listening "$PROXY_PORT" || die "8083 代理启动失败，见 $STATE_DIR/metro-proxy.log"

# ─────────────────────────────────────────────────────────────
# 3. 拉起三条 pinggy 隧道（依次错开 1 秒，失败自动重试）
# ─────────────────────────────────────────────────────────────
log "拉起三条 pinggy 隧道（免费档，60 分钟过期）…"
tunnel_target() {
  case "$1" in
    api) echo "$API_PORT" ;;
    h5) echo "$H5_PORT" ;;
    metro) echo "$PROXY_PORT" ;; # Metro 隧道指向 8083 代理，不直连 8082
  esac
}
start_one_tunnel() { # start_one_tunnel <name>
  local name="$1" target
  target="$(tunnel_target "$name")"
  rm -f "$STATE_DIR/tunnel-${name}.log"
  launch_daemon "$STATE_DIR/tunnel-${name}.pid" "$STATE_DIR/tunnel-${name}.log" "$ROOT" \
    ssh \
    -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
    -o ServerAliveInterval=15 -o ServerAliveCountMax=80 -o TCPKeepAlive=yes -o ExitOnForwardFailure=yes \
    -o ConnectTimeout=15 \
    -p 443 -R0:localhost:"$target" a.pinggy.io >/dev/null
}

for name in api h5 metro; do
  url=""
  for attempt in 1 2 3; do
    start_one_tunnel "$name"
    for _ in $(seq 1 20); do
      url="$(tunnel_url "$STATE_DIR/tunnel-${name}.log")"
      [[ -n "$url" ]] && break
      sleep 1
    done
    [[ -n "$url" ]] && break
    warn "${name} 隧道第 ${attempt} 次未建立，清理后重试 …"
    kill_pidfile "$STATE_DIR/tunnel-${name}.pid"
    sleep 3
  done
  [[ -n "$url" ]] || { tr '\r' '\n' < "$STATE_DIR/tunnel-${name}.log" | tail -5 >&2; die "${name} 隧道未拿到公网 URL（pinggy 限流或网络问题，稍后重跑本脚本）"; }
  case "$name" in
    api) API_TUNNEL="$url" ;;
    h5) H5_TUNNEL="$url" ;;
    metro) METRO_TUNNEL="$url" ;;
  esac
  log "${name} 隧道：$url"
done
API_TUNNEL="${API_TUNNEL:-}" H5_TUNNEL="${H5_TUNNEL:-}" METRO_TUNNEL="${METRO_TUNNEL:-}"
log "API 隧道：$API_TUNNEL"
log "H5  隧道：$H5_TUNNEL"
log "Metro 隧道：$METRO_TUNNEL"

# ─────────────────────────────────────────────────────────────
# 4. 用新隧道地址重启 Metro（默认复用缓存；--clear 才清缓存）
# ─────────────────────────────────────────────────────────────
restart_metro

log "等待 Metro 首次响应清单（云主机冷启动约 1~5 分钟，最长等 10 分钟）…"
wait_manifest 600 90 || { tr '\r' '\n' < "$STATE_DIR/expo.log" | tail -10 >&2; die "Metro 长时间未响应清单，请看 $STATE_DIR/expo.log"; }

# ─────────────────────────────────────────────────────────────
# 5. 校验清单 extra 里的地址已换成本次新隧道 + 后台预热 Android bundle
# ─────────────────────────────────────────────────────────────
manifest_ok=0
verify_manifest_and_prewarm manifest_ok

# ─────────────────────────────────────────────────────────────
# 6. 生成 exp:// 二维码
# ─────────────────────────────────────────────────────────────
EXP_URL="exp://${METRO_TUNNEL#https://}"
if [[ "$manifest_ok" == "1" ]]; then
  python3 - "$EXP_URL" "$QR_OUT" <<'PY'
import sys, qrcode
from qrcode.constants import ERROR_CORRECT_M
url, out = sys.argv[1], sys.argv[2]
qr = qrcode.QRCode(error_correction=ERROR_CORRECT_M, box_size=10, border=2)
qr.add_data(url)
qr.make(fit=True)
img = qr.make_image(fill_color="black", back_color="white").convert("RGB")
img.resize((640, 640)).save(out)
PY
  log "二维码已写入：$QR_OUT"
else
  warn "跳过生成二维码（清单未校验通过，避免给出不可用地址）"
fi

# ─────────────────────────────────────────────────────────────
# 7. 输出结果
# ─────────────────────────────────────────────────────────────
EXPIRE_AT="$(date -d "@$(( $(stat -c %Y "$STATE_DIR/tunnel-metro.log") + PINGGY_EXPIRE_MINUTES * 60 ))" '+%H:%M' 2>/dev/null || echo '?')"
echo
echo "==================== 真机调试链路就绪 ===================="
printf '  Expo Go 输入  : %s\n' "$EXP_URL"
printf '  二维码        : %s\n' "$([[ $manifest_ok == 1 ]] && echo "$QR_OUT" || echo '（未生成）')"
printf '  API / Socket  : %s  (/api/v1)\n' "$API_TUNNEL"
printf '  web-consumer  : %s\n' "$H5_TUNNEL"
printf '  Metro 隧道    : %s  (-> 8083 代理 -> 8082)\n' "$METRO_TUNNEL"
printf '  隧道过期时间  : 约 %s（pinggy 免费档 60 分钟；过期后重新执行本脚本即可）\n' "$EXPIRE_AT"
printf '  状态 / 停止   : bash scripts/dev/expo-tunnel.sh --status | --stop\n'
echo "=========================================================="