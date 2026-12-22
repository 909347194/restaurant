-- 0052：菜品域统一读模型 —— 消除分类双轨与规格双轨的物理根源
-- 文件名说明：本迁移原编号 0050，与 `0050_attendance_read_split.sql` 撞号（CI guard 要求 ≥0047 编号唯一），
--   已改号为 0052 并排在 0051 之后（与考勤权限两迁移无依赖关系）。已按旧名 `0050_unify_menu_model.sql`
--   执行过的库，迁移器会按新文件名再跑一次：本文件幂等（列/JSONB 键已处理则全部跳过），并在末尾把
--   旧文件名记录从 schema_migrations 清掉，避免同一迁移记两条。
-- 背景：见 docs/design/2026-12-22-菜品域统一抽象与菜单工作区设计.md
--   1) goods.category 是自 0003 遗留的过渡文本列，正式分类是 categories 树 + goods.category_id。
--      先按名称回填分类树，再删除过渡列，使「分类」只有 category_id 一个真相。
--   2) store_dish_profiles.data 里的 spec（自由规格文本）与 goods_skus（计价分量/规格）双轨；
--      unit 与 goods.unit 重复。将 spec 改义为「本店出品口径说明」portionNote（仅展示、不参与计价），
--      删除 unit，使「可选分量/规格」只有 goods_skus 一个计价真相。
-- 迁移幂等：可重复执行。

-- ---------- 1. 回填历史 goods.category 文本到 categories 树 ----------
-- 必须先用 information_schema 判断旧列是否还在：列已删除后再跑本 DO 块，FOR 查询会在解析时直接报
-- 「column g.category does not exist」（PL/pgSQL 里 IF 分支内的 SQL 只在真正执行到时才解析）。
DO $$
DECLARE
  r RECORD;
  cid uuid;
  legacy_code varchar(32);
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'goods' AND column_name = 'category'
  ) THEN
    RETURN;
  END IF;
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

-- 清掉旧文件名记录（历史上按撞号名 0050_unify_menu_model.sql 执行过的库会留下这一条；本题按新名已记账，删旧留新）
DELETE FROM schema_migrations WHERE name = '0050_unify_menu_model.sql';
