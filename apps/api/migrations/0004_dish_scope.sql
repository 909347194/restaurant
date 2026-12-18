-- 0004：菜品分发范围（方案 C：默认全网可见 + 按组织节点的白名单授权）
-- 背景：品牌菜品库全局一份；绝大多数标准菜全网通用，零配置。
--   只有区域特供 / 新品试点 / 门店专属菜才需要维护分发范围。
-- 组织节点挂接：分发范围挂在 org_units（REGION / STORE）而非具体门店，
--   门店经 org_closure 继承祖先授权，区域授一次权即覆盖区域下所有门店。
-- 一期只做白名单（INCLUDE）：PARTIAL 时命中授权才可见；不做排除模式。
-- 业务决策见 docs/devlog/2026-12-19.md：有差异化菜单，但无「全网可卖、排除个别店」场景。

ALTER TABLE dishes
  ADD COLUMN IF NOT EXISTS distribution_scope varchar(16) NOT NULL DEFAULT 'ALL';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_dish_distribution_scope') THEN
    ALTER TABLE dishes ADD CONSTRAINT chk_dish_distribution_scope
      CHECK (distribution_scope IN ('ALL', 'PARTIAL'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS dish_scope (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dish_id     uuid NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  org_unit_id uuid NOT NULL REFERENCES org_units(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_dish_scope UNIQUE (dish_id, org_unit_id)
);
CREATE INDEX IF NOT EXISTS idx_dish_scope_dish ON dish_scope (dish_id);
CREATE INDEX IF NOT EXISTS idx_dish_scope_org ON dish_scope (org_unit_id);

COMMENT ON COLUMN dishes.distribution_scope IS '分发策略：ALL=全网可见（默认），PARTIAL=仅授权范围可见';
COMMENT ON TABLE dish_scope IS '菜品分发白名单：挂组织节点，门店经闭包继承；一期不做排除模式';
