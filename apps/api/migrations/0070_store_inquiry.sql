-- 0070：门店咨询（联系门店）开关
-- 开启后顾客未扫码也可按门店发起售前咨询；默认关闭，逐店由总部在顾客端设置中开启。
ALTER TABLE store_consumer_settings
  ADD COLUMN IF NOT EXISTS inquiry_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN store_consumer_settings.inquiry_enabled IS '门店咨询开关：开启后顾客端展示“联系门店”，未开台也可发起咨询';
