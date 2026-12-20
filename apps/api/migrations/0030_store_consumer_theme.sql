-- 多门店顾客端：门店级主题预设（同品牌不同店可有各自视觉风格）
ALTER TABLE store_consumer_settings
  ADD COLUMN IF NOT EXISTS theme_preset VARCHAR(20) NOT NULL DEFAULT 'CLASSIC';
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'store_consumer_settings_theme_check'
  ) THEN
    ALTER TABLE store_consumer_settings
      ADD CONSTRAINT store_consumer_settings_theme_check
      CHECK (theme_preset IN ('CLASSIC','TEA','COFFEE','BISTRO'));
  END IF;
END $$;
