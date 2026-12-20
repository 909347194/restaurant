-- 0031：门店顾客端品牌与业态模板（总部统一配置、门店级覆盖）
-- 1) 新增业态模板 template_key（QUICK_ORDER / GROUP_DINING）与门店品牌素材（Logo/封面/主标题/强调色）；
-- 2) 主题预设扩展 BBQ / HOTPOT，支持烤肉、火锅等不同业态门店风格。

ALTER TABLE store_consumer_settings
  ADD COLUMN IF NOT EXISTS template_key VARCHAR(20) NOT NULL DEFAULT 'QUICK_ORDER',
  ADD COLUMN IF NOT EXISTS logo_url VARCHAR(500),
  ADD COLUMN IF NOT EXISTS cover_url VARCHAR(500),
  ADD COLUMN IF NOT EXISTS hero_title VARCHAR(40),
  ADD COLUMN IF NOT EXISTS accent_color VARCHAR(7);

ALTER TABLE store_consumer_settings
  DROP CONSTRAINT IF EXISTS store_consumer_settings_theme_check;
ALTER TABLE store_consumer_settings
  ADD CONSTRAINT store_consumer_settings_theme_check
  CHECK (theme_preset IN ('CLASSIC','TEA','COFFEE','BISTRO','BBQ','HOTPOT'));

ALTER TABLE store_consumer_settings
  DROP CONSTRAINT IF EXISTS store_consumer_settings_template_check;
ALTER TABLE store_consumer_settings
  ADD CONSTRAINT store_consumer_settings_template_check
  CHECK (template_key IN ('QUICK_ORDER','GROUP_DINING'));

ALTER TABLE store_consumer_settings
  DROP CONSTRAINT IF EXISTS store_consumer_settings_accent_check;
ALTER TABLE store_consumer_settings
  ADD CONSTRAINT store_consumer_settings_accent_check
  CHECK (accent_color IS NULL OR accent_color ~ '^#[0-9A-Fa-f]{6}$');
