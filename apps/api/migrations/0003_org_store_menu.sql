-- 0003：组织树（方案 C）+ 门店 + 品牌菜品库 + 门店菜品
-- 组织树：org_units 邻接表存父子；org_closure 闭包表存所有祖先-后代对（含自身，depth=0）。
--   配置时（增删改节点）递归重算闭包，请求时按祖先一次查表即得全部后代，O(1)。
-- 总部 HQ 为根节点，由种子创建且唯一；区域/门店为普通节点。
-- 门店可改价，但只能在品牌菜品库给的 [min_price, max_price] 范围内。

-- 组织单元
CREATE TABLE IF NOT EXISTS org_units (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        varchar(32) NOT NULL UNIQUE,
  name        varchar(64) NOT NULL,
  type        varchar(16) NOT NULL CHECK (type IN ('HQ','REGION','STORE')),
  parent_id   uuid REFERENCES org_units(id),
  status      varchar(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_org_units_parent ON org_units (parent_id);
CREATE INDEX IF NOT EXISTS idx_org_units_type ON org_units (type);

-- 闭包表：ancestor_id 到 descendant_id 的距离；含自身 (depth=0)
CREATE TABLE IF NOT EXISTS org_closure (
  ancestor_id   uuid NOT NULL REFERENCES org_units(id) ON DELETE CASCADE,
  descendant_id uuid NOT NULL REFERENCES org_units(id) ON DELETE CASCADE,
  depth         integer NOT NULL,
  PRIMARY KEY (ancestor_id, descendant_id)
);
CREATE INDEX IF NOT EXISTS idx_org_closure_descendant ON org_closure (descendant_id);

-- 门店经营实体：与 STORE 类型组织单元一一对应
CREATE TABLE IF NOT EXISTS stores (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_unit_id    uuid NOT NULL UNIQUE REFERENCES org_units(id),
  name           varchar(64) NOT NULL,
  address        varchar(200),
  phone          varchar(20),
  business_hours varchar(100),
  status         varchar(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- 品牌菜品库：总部维护，指导价与门店可改价范围
CREATE TABLE IF NOT EXISTS dishes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        varchar(32) NOT NULL UNIQUE,
  name        varchar(64) NOT NULL,
  category    varchar(32),
  description text,
  image_url   varchar(300),
  guide_price numeric(10,2) NOT NULL CHECK (guide_price >= 0),
  min_price   numeric(10,2) NOT NULL CHECK (min_price >= 0),
  max_price   numeric(10,2) NOT NULL CHECK (max_price >= 0),
  status      varchar(16) NOT NULL DEFAULT 'ENABLED' CHECK (status IN ('ENABLED','DISABLED')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_dish_price_range CHECK (min_price <= guide_price AND guide_price <= max_price)
);
CREATE INDEX IF NOT EXISTS idx_dishes_status ON dishes (status);
CREATE INDEX IF NOT EXISTS idx_dishes_category ON dishes (category);

-- 门店菜品：门店维度在售状态 + 实际售价（售价范围由 service 校验后写入，DB 侧用触发器/约束兜底见下）
CREATE TABLE IF NOT EXISTS store_dishes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id   uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  dish_id    uuid NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  price      numeric(10,2) NOT NULL CHECK (price >= 0),
  status     varchar(16) NOT NULL DEFAULT 'ON_SALE' CHECK (status IN ('ON_SALE','OFF_SALE','SOLD_OUT')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_store_dish UNIQUE (store_id, dish_id)
);
CREATE INDEX IF NOT EXISTS idx_store_dishes_store ON store_dishes (store_id);
CREATE INDEX IF NOT EXISTS idx_store_dishes_dish ON store_dishes (dish_id);

-- DB 兜底：门店售价必须落在所属菜品的总部价格范围内（防止绕过 service 直接写库）
CREATE OR REPLACE FUNCTION check_store_dish_price() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM dishes d
    WHERE d.id = NEW.dish_id AND NEW.price BETWEEN d.min_price AND d.max_price
  ) THEN
    RAISE EXCEPTION '门店售价必须在总部给定价格范围内';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_store_dish_price ON store_dishes;
CREATE TRIGGER trg_store_dish_price
  BEFORE INSERT OR UPDATE OF price, dish_id ON store_dishes
  FOR EACH ROW EXECUTE FUNCTION check_store_dish_price();
