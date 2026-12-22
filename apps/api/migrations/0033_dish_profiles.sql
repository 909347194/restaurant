-- 菜品详细档案：品牌层事实（超管全网维护，审核发布后才可被 AI/顾客消费）
-- + 门店层经营信息（店长本店维护；价格与上下架仍在 store_goods，不在此复制）。
CREATE TABLE IF NOT EXISTS dish_profiles (
  goods_id UUID PRIMARY KEY REFERENCES goods(id) ON DELETE CASCADE,
  data JSONB NOT NULL,
  review_status VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
  version INTEGER NOT NULL DEFAULT 1,
  maintainer_id UUID REFERENCES employees(id) ON DELETE SET NULL,
  reviewer_id UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_dish_profiles_review CHECK (review_status IN ('DRAFT', 'PENDING', 'PUBLISHED'))
);

CREATE INDEX IF NOT EXISTS idx_dish_profiles_review ON dish_profiles (review_status);

CREATE TABLE IF NOT EXISTS store_dish_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  goods_id UUID NOT NULL REFERENCES goods(id) ON DELETE CASCADE,
  data JSONB NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  maintainer_id UUID REFERENCES employees(id) ON DELETE SET NULL,
  reviewer_id UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_store_dish_profiles UNIQUE (store_id, goods_id)
);

CREATE INDEX IF NOT EXISTS idx_store_dish_profiles_store ON store_dish_profiles (store_id);
