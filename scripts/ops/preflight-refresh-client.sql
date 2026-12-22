-- 迁移 0044 上线预检：0044 会重建 refresh_tokens_client_check 为
-- client IN ('web', 'desktop-cashier', 'mobile-app')。执行迁移前在目标库确认没有非法值。
-- 用法：psql "$DATABASE_URL" -f scripts/ops/preflight-refresh-client.sql
SELECT client, count(*)::int AS token_count
FROM refresh_tokens
WHERE client NOT IN ('web', 'desktop-cashier', 'mobile-app')
GROUP BY client
ORDER BY client;
-- 期望返回 0 行。若有非法值：先人工订正（或删除已失效 token 行），再执行迁移 0044。
