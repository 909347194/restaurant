-- 0005：命名泛化 dishes → goods + 多级分类树 + 计价类型/单位
-- 背景：商品模型一期（见 docs/design/2026-12-19-商品模型设计.md）。
--   商品范围从"菜品"扩到"菜 / 酒水 / 包装零售"，顶层概念应是商品(goods)，
--   菜品只是分类树里的一个节点。表名/API 顺势改名，借一期重构一次到位。
-- 迁移不可变：0003/0004 已执行过，本迁移用 RENAME 平滑升级，不动历史迁移。

-- ---------- 1. 三张表改名 ----------
ALTER TABLE dish_scope RENAME TO goods_scope;
ALTER TABLE store_dishes RENAME TO store_goods;
ALTER TABLE dishes RENAME TO goods;

-- 列改名（dish_id → goods_id），三个表各自处理
ALTER TABLE goods_scope RENAME COLUMN dish_id TO goods_id;
ALTER TABLE store_goods RENAME COLUMN dish_id TO goods_id;

-- ---------- 2. 约束 / 索引改名（可读性，非功能必需） ----------
ALTER TABLE goods RENAME CONSTRAINT chk_dish_price_range TO chk_goods_price_range;
ALTER TABLE goods RENAME CONSTRAINT chk_dish_distribution_scope TO chk_goods_distribution_scope;
ALTER TABLE goods_scope RENAME CONSTRAINT uq_dish_scope TO uq_goods_scope;
ALTER TABLE store_goods RENAME CONSTRAINT uq_store_dish TO uq_store_goods;

ALTER INDEX idx_dishes_status RENAME TO idx_goods_status;
ALTER INDEX idx_dishes_category RENAME TO idx_goods_category;
ALTER INDEX idx_dish_scope_dish RENAME TO idx_goods_scope_goods;
ALTER INDEX idx_dish_scope_org RENAME TO idx_goods_scope_org;
ALTER INDEX idx_store_dishes_store RENAME TO idx_store_goods_store;
ALTER INDEX idx_store_dishes_dish RENAME TO idx_store_goods_goods;

-- ---------- 3. 价格触发器：函数体与触发器名同步（函数体硬编码了 dishes） ----------
DROP TRIGGER IF EXISTS trg_store_dish_price ON store_goods;
CREATE OR REPLACE FUNCTION check_store_goods_price() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM goods g
    WHERE g.id = NEW.goods_id AND NEW.price BETWEEN g.min_price AND g.max_price
  ) THEN
    RAISE EXCEPTION '门店售价必须在总部给定价格范围内';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP FUNCTION IF EXISTS check_store_dish_price();
CREATE TRIGGER trg_store_goods_price
  BEFORE INSERT OR UPDATE OF price, goods_id ON store_goods
  FOR EACH ROW EXECUTE FUNCTION check_store_goods_price();

-- ---------- 4. 多级分类树（邻接表；层级浅，不必闭包，递归 CTE 即可） ----------
CREATE TABLE IF NOT EXISTS categories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        varchar(32) NOT NULL UNIQUE,
  name        varchar(64) NOT NULL,
  parent_id   uuid REFERENCES categories(id) ON DELETE RESTRICT,
  sort_order  integer NOT NULL DEFAULT 0,
  status      varchar(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories (parent_id);

-- ---------- 5. goods 新增分类外键 + 计价类型 + 单位 ----------
ALTER TABLE goods
  ADD COLUMN IF NOT EXISTS category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS pricing_type varchar(16) NOT NULL DEFAULT 'FIXED',
  ADD COLUMN IF NOT EXISTS unit varchar(16) NOT NULL DEFAULT '份';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_goods_pricing_type') THEN
    ALTER TABLE goods ADD CONSTRAINT chk_goods_pricing_type
      CHECK (pricing_type IN ('FIXED','WEIGHTED'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_goods_category ON goods (category_id);

COMMENT ON TABLE goods IS '品牌商品库：总部维护，含菜/酒水/包装零售；价格范围与门店改价约束在此层';
COMMENT ON TABLE categories IS '商品分类树：多级邻接表，商品挂叶子节点';
COMMENT ON COLUMN goods.pricing_type IS '计价类型：FIXED=按份/件固定价；WEIGHTED=按重量单价×重量（一期手工输入重量）';
COMMENT ON COLUMN goods.unit IS '计量单位：份/个/斤/kg 等；称重时用于单价与重量口径';
COMMENT ON COLUMN goods.category_id IS '商品所属分类（叶子节点）；原 category 字符串字段保留作过渡';
