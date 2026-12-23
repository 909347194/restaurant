-- 0059：门店打印内容（小票模板）配置
-- 门店级一份：抬头附注（地址/电话）、结账单/后厨单页脚、打印份数（1-3）。
-- 任务入队时快照进 payload.printSettings：改配置只影响之后新建的任务，历史任务与补打按原快照出纸。
CREATE TABLE IF NOT EXISTS print_settings (
  store_id uuid PRIMARY KEY REFERENCES stores(id) ON DELETE CASCADE,
  header_note varchar(160) NOT NULL DEFAULT '',
  receipt_footer varchar(160) NOT NULL DEFAULT '谢谢惠顾，欢迎再次光临',
  kitchen_footer varchar(160) NOT NULL DEFAULT '请尽快出餐',
  receipt_copies integer NOT NULL DEFAULT 1,
  kitchen_copies integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES employees(id),
  CONSTRAINT chk_print_settings_receipt_copies CHECK (receipt_copies BETWEEN 1 AND 3),
  CONSTRAINT chk_print_settings_kitchen_copies CHECK (kitchen_copies BETWEEN 1 AND 3)
);
