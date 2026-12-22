-- 来源端审计巡检（近 24 小时）：任何非 0 行都应触发告警。
-- 用法：psql "$DATABASE_URL" -f scripts/ops/write-source-unknown-check.sql
-- 含义：source='unknown' 只允许出现在迁移 0044 之前的历史数据；上线后的新写入应为
--       web / desktop-workbench / mobile-app / system 之一。TOTAL > 0 说明有写路径漏填来源。
WITH recent_audit_rows AS (
  SELECT 'operation_logs'::text AS table_name, source, created_at AS occurred_at
  FROM operation_logs
  UNION ALL
  SELECT 'settlement_events', source, created_at
  FROM settlement_events
  UNION ALL
  SELECT 'print_task_events', source, created_at
  FROM print_task_events
  UNION ALL
  SELECT 'inventory_movements', source, created_at
  FROM inventory_movements
  UNION ALL
  SELECT 'purchase_orders', source, created_at
  FROM purchase_orders
  UNION ALL
  SELECT 'purchase_orders.approved_source', approved_source, COALESCE(approved_at, updated_at)
  FROM purchase_orders
  WHERE approved_source IS NOT NULL
  UNION ALL
  SELECT 'inventory_counts', source, created_at
  FROM inventory_counts
  UNION ALL
  SELECT 'inventory_counts.reviewed_source', reviewed_source, COALESCE(reviewed_at, updated_at)
  FROM inventory_counts
  WHERE reviewed_source IS NOT NULL
)
SELECT COALESCE(table_name, 'TOTAL') AS table_name, count(*)::int AS unknown_rows
FROM recent_audit_rows
WHERE source = 'unknown'
  AND occurred_at >= now() - interval '24 hours'
GROUP BY ROLLUP (table_name)
ORDER BY (table_name IS NULL), unknown_rows DESC, table_name;
