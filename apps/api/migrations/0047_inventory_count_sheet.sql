-- 0047：库存盘点改为「门店录入 → 管理端核对」两段式（盘点单）。
-- 口径（2026-12-21 用户确认）：
--   采购与盘点由店长/经理、厨师长（含副厨师长）在 desktop 工作台（店长工作台 / 厨师长工作台）录入收集；
--   web-management 负责核对（采购审核入库、盘点单核对确认 / 驳回）。
-- 因此盘点不再由录入端直接改库存：
--   1) 门店提交盘点单（status=PENDING）只快照「提交时账面数量」，不改 inventories；
--   2) 管理端核对 CONFIRM 时按「实盘 − 提交时账面」的差额调账，并写 COUNT_ADJUST 流水（ref_type=INVENTORY_COUNT）；
--   3) 管理端 REJECT 时仅记驳回原因，不改库存，门店可重新录入。
-- 旧的直接调整接口 POST /stock/inventories/adjust 在本迁移后下线（无表结构变更，仅说明）。

-- 盘点单号序列：全局唯一，前缀 IC-日期 由应用层拼装（对齐 purchase_order_no_seq）
CREATE SEQUENCE IF NOT EXISTS inventory_count_no_seq START 1;

CREATE TABLE IF NOT EXISTS inventory_counts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  count_no varchar(32) NOT NULL UNIQUE,
  store_id uuid NOT NULL REFERENCES stores(id),
  status varchar(16) NOT NULL DEFAULT 'PENDING',
  note varchar(200),
  created_by uuid NOT NULL REFERENCES employees(id),
  created_by_name varchar(32) NOT NULL,
  reviewed_by uuid REFERENCES employees(id),
  reviewed_by_name varchar(32),
  reviewed_at timestamptz,
  review_note varchar(200),
  -- 录入来源端（desktop-workbench）与核对来源端（web），服务端推导，客户端不可声明
  source varchar(24) NOT NULL DEFAULT 'unknown',
  reviewed_source varchar(24),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_counts_status_check CHECK (status IN ('PENDING', 'CONFIRMED', 'REJECTED')),
  CONSTRAINT inventory_counts_source_check
    CHECK (source IN ('web', 'desktop-workbench', 'mobile-app', 'system', 'unknown')),
  CONSTRAINT inventory_counts_reviewed_source_check
    CHECK (reviewed_source IS NULL OR reviewed_source IN ('web', 'desktop-workbench', 'mobile-app', 'system', 'unknown'))
);

CREATE INDEX IF NOT EXISTS idx_inventory_counts_store ON inventory_counts (store_id);
CREATE INDEX IF NOT EXISTS idx_inventory_counts_status ON inventory_counts (status);
CREATE INDEX IF NOT EXISTS idx_inventory_counts_created_at ON inventory_counts (created_at);

CREATE TABLE IF NOT EXISTS inventory_count_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  count_id uuid NOT NULL REFERENCES inventory_counts(id) ON DELETE CASCADE,
  goods_id uuid NOT NULL REFERENCES goods(id),
  -- 商品名 / 单位 / 提交时账面数量均为录入时快照，后续改名或库存变动不影响历史盘点单
  goods_name varchar(64) NOT NULL,
  unit varchar(16) NOT NULL,
  book_quantity numeric(12, 3) NOT NULL,
  counted_quantity numeric(12, 3) NOT NULL,
  diff numeric(12, 3) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_inventory_count_items_count_goods UNIQUE (count_id, goods_id),
  CONSTRAINT chk_inventory_count_items_counted_nonneg CHECK (counted_quantity >= 0),
  CONSTRAINT chk_inventory_count_items_book_nonneg CHECK (book_quantity >= 0)
);

CREATE INDEX IF NOT EXISTS idx_inventory_count_items_count ON inventory_count_items (count_id);
CREATE INDEX IF NOT EXISTS idx_inventory_count_items_goods ON inventory_count_items (goods_id);

COMMENT ON TABLE inventory_counts IS '库存盘点单：门店录入（PENDING）→ 管理端核对（CONFIRMED/REJECTED）';
COMMENT ON COLUMN inventory_count_items.book_quantity IS '提交盘点单时的账面数量快照';
COMMENT ON COLUMN inventory_count_items.diff IS '实盘 − 账面（盘点盈亏），核对确认时按此差额调账';
