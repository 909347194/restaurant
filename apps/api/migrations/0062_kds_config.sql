-- 0062：后厨大屏（KDS）展示配置（门店级一份，全店大屏共用；店长/经理或超管在收银台设置页修改）
-- 只配置"怎么展示"，不改任何人工作业流程；大屏本身始终只读，且永不显示轮换秒数/倒计时。
ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS kds_auto_rotate boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS kds_rotate_seconds smallint NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS kds_rotate_order varchar(8) NOT NULL DEFAULT 'FIFO',
  ADD COLUMN IF NOT EXISTS kds_show_wait_time boolean NOT NULL DEFAULT true;

ALTER TABLE stores DROP CONSTRAINT IF EXISTS chk_stores_kds_rotate_seconds;
ALTER TABLE stores ADD CONSTRAINT chk_stores_kds_rotate_seconds
  CHECK (kds_rotate_seconds BETWEEN 2 AND 30);

ALTER TABLE stores DROP CONSTRAINT IF EXISTS chk_stores_kds_rotate_order;
ALTER TABLE stores ADD CONSTRAINT chk_stores_kds_rotate_order
  CHECK (kds_rotate_order IN ('FIFO','TABLE'));

COMMENT ON COLUMN stores.kds_auto_rotate IS '后厨大屏：是否自动逐桌轮换（false=固定当前桌，点右侧桌台手动切换）';
COMMENT ON COLUMN stores.kds_rotate_seconds IS '后厨大屏：每桌停留秒数（2–30，默认 5；大屏不显示秒数）';
COMMENT ON COLUMN stores.kds_rotate_order IS '后厨大屏：轮换顺序 FIFO=先到先做；TABLE=按桌号（外带最后）';
COMMENT ON COLUMN stores.kds_show_wait_time IS '后厨大屏：桌卡右上角是否显示"已等 X 分"（中性提示）';
