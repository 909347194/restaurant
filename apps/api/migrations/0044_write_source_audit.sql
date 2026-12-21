-- 上线预检：本迁移会重建 refresh_tokens_client_check（允许 web/desktop-cashier/mobile-app）。
-- 执行前请先跑 scripts/ops/preflight-refresh-client.sql，确认无非法 client 值，否则迁移失败。

-- 多端写入口的「来源端」审计（多端写入不可怕，不可排查才可怕）：
-- 每条关键写留痕除操作人/时间/事由/前后值外，再记录「请求来自哪一端」。
-- 来源端由服务端从访问令牌来源（jwt src：desktop-workbench / mobile-app，缺省 web）或
-- 无员工上下文的系统流转（system）推导，客户端无法自行声明。
-- 默认值 'unknown' 仅用于迁移前的历史数据，以及未来漏标来源时的显式信号（正常不应新增）。

ALTER TABLE refresh_tokens DROP CONSTRAINT IF EXISTS refresh_tokens_client_check;
ALTER TABLE refresh_tokens
  ADD CONSTRAINT refresh_tokens_client_check CHECK (client IN ('web', 'desktop-cashier', 'mobile-app'));

-- 1) 通用操作日志（改价/退款/免单/员工/权限/公告/排班等全部关键动作）
ALTER TABLE operation_logs
  ADD COLUMN source varchar(24) NOT NULL DEFAULT 'unknown';
ALTER TABLE operation_logs
  ADD CONSTRAINT operation_logs_source_check
  CHECK (source IN ('web', 'desktop-workbench', 'mobile-app', 'system', 'unknown'));

-- 2) 日结（店外锁定 / 反结 与 店内结班同表留痕）
ALTER TABLE settlement_events
  ADD COLUMN source varchar(24) NOT NULL DEFAULT 'unknown';
ALTER TABLE settlement_events
  ADD CONSTRAINT settlement_events_source_check
  CHECK (source IN ('web', 'desktop-workbench', 'mobile-app', 'system', 'unknown'));

-- 3) 打印任务事件（人工异常确认 / 补打 与 系统自动流转同时间线）
ALTER TABLE print_task_events
  ADD COLUMN source varchar(24) NOT NULL DEFAULT 'unknown';
ALTER TABLE print_task_events
  ADD CONSTRAINT print_task_events_source_check
  CHECK (source IN ('web', 'desktop-workbench', 'mobile-app', 'system', 'unknown'));

-- 4) 库存流水（采购入库 / 盘点调整 / 销售扣减 / 退单冲回）
ALTER TABLE inventory_movements
  ADD COLUMN source varchar(24) NOT NULL DEFAULT 'unknown';
ALTER TABLE inventory_movements
  ADD CONSTRAINT inventory_movements_source_check
  CHECK (source IN ('web', 'desktop-workbench', 'mobile-app', 'system', 'unknown'));

-- 5) 采购单：建单来源 + 审核（入库）来源
ALTER TABLE purchase_orders
  ADD COLUMN source varchar(24) NOT NULL DEFAULT 'unknown';
ALTER TABLE purchase_orders
  ADD CONSTRAINT purchase_orders_source_check
  CHECK (source IN ('web', 'desktop-workbench', 'mobile-app', 'system', 'unknown'));
ALTER TABLE purchase_orders
  ADD COLUMN approved_source varchar(24);
ALTER TABLE purchase_orders
  ADD CONSTRAINT purchase_orders_approved_source_check
  CHECK (approved_source IS NULL OR approved_source IN ('web', 'desktop-workbench', 'mobile-app', 'system', 'unknown'));

-- 写入口追查常用过滤：来源端 + 时间
CREATE INDEX idx_operation_logs_source_created ON operation_logs (source, created_at DESC);
CREATE INDEX idx_inventory_movements_source_created ON inventory_movements (source, created_at DESC);
