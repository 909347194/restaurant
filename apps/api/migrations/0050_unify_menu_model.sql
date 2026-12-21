-- 0050：菜品域统一读模型 —— 消除分类双轨与规格双轨的物理根源
-- 背景：见 docs/design/2026-12-22-菜品域统一抽象与菜单工作区设计.md
--   1) goods.category 是自 0003 遗留的过渡文本列，正式分类是 categories 树 + goods.category_id。
--      先按名称回填分类树，再删除过渡列，使「分类」只有 category_id 一个真相。
--   2) store_dish_profiles.data 里的 spec（自由规格文本）与 goods_skus（计价分量/规格）双轨；
--      unit 与 goods.unit 重复。将 spec 改义为「本店出品口径说明」portionNote（仅展示、不参与计价），
--      删除 unit，使「可选分量/规格」只有 goods_skus 一个计价真相。
-- 迁移幂等：可重复执行。

-- ---------- 1. 回填历史 goods.category 文本到 categories 树 ----------
DO $$
DECLARE
  r RECORD;
  cid uuid;
  legacy_code varchar(32);
BEGIN
  FOR r IN
    SELECT DISTINCT g.category
    FROM goods g
    WHERE g.category IS NOT NULL
      AND btrim(g.category) <> ''
      AND g.category_id IS NULL
  LOOP
    legacy_code := 'LEGACY_' || substr(replace(md5(r.category), '-', ''), 1, 24);
    SELECT id INTO cid FROM categories WHERE code = legacy_code LIMIT 1;
    IF cid IS NULL THEN
      SELECT id INTO cid FROM categories WHERE name = r.category LIMIT 1;
    END IF;
    IF cid IS NULL THEN
      INSERT INTO categories (code, name, sort_order, status)
      VALUES (legacy_code, left(r.category, 64), 1000, 'ACTIVE')
      RETURNING id INTO cid;
    END IF;
    UPDATE goods SET category_id = cid, updated_at = now()
    WHERE category = r.category AND category_id IS NULL;
  END LOOP;
END $$;

-- 删除过渡分类列（依赖其上的 idx_goods_category_legacy 随之删除）
ALTER TABLE goods DROP COLUMN IF EXISTS category;

-- ---------- 2. 门店菜品经营档案：spec → portionNote，删除 unit ----------
-- 历史 JSONB 可能含 spec/unit 键；保留其余字段（saleWindows/comboGoodsIds/practiceNote）。
UPDATE store_dish_profiles
SET data = (
  (data - 'unit' - 'spec')
  || CASE
       WHEN data ? 'portionNote' THEN '{}'::jsonb
       WHEN data ? 'spec' AND jsonb_typeof(data->'spec') = 'string'
         THEN jsonb_build_object('portionNote', data->'spec')
       ELSE '{}'::jsonb
     END
),
updated_at = now()
WHERE data ? 'spec' OR data ? 'unit';

COMMENT ON COLUMN goods.category_id IS '商品所属分类（categories 树节点）；分类唯一真相，已移除旧 category 文本列';
COMMENT ON COLUMN store_dish_profiles.data IS
  '门店经营信息 JSONB（portionNote 本店出品口径说明 / saleWindows 可售时段 / comboGoodsIds 套餐关系 / practiceNote 内部做法备注）；不含计价规格，计价分量/规格统一在 goods_skus';
