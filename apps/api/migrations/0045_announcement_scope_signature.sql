-- 公告升级（2026-12-21 用户口径：店长 + 总部职能域可发布；公告要署名、有时间、可追溯）：
-- 1) 发布权：由 shared/rbac.ts 权限种子授予「店长 + 总部职能域（domain = HQ）」，重跑 seed 生效（无表结构变更）；
-- 2) 范围：从「全部（store_id NULL）/ 单店」升级为 scope_type = ALL（全部门店）/ STORES（指定门店 1..N）；
--    新增 announcement_stores 关联表；旧 store_id 列保留（单店兼容），历史单店公告回填成 STORES + 关联行；
-- 3) 署名：created_by_title = 发布时身份快照（如「总部 · 超级管理员」「武汉光谷店 · 店长」），不随调岗/改名漂移；
-- 4) 撤回留痕：revoked_by / revoked_by_name + revoked_at（已有）。

ALTER TABLE announcements
  ADD COLUMN scope_type varchar(16) NOT NULL DEFAULT 'ALL',
  ADD COLUMN created_by_title varchar(64) NOT NULL DEFAULT '',
  ADD COLUMN revoked_by uuid REFERENCES employees(id),
  ADD COLUMN revoked_by_name varchar(32) NOT NULL DEFAULT '';

ALTER TABLE announcements
  ADD CONSTRAINT chk_announcements_scope_type CHECK (scope_type IN ('ALL', 'STORES'));

CREATE TABLE announcement_stores (
  announcement_id uuid NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  PRIMARY KEY (announcement_id, store_id)
);
CREATE INDEX idx_announcement_stores_store ON announcement_stores(store_id);

-- 回填历史单店公告：store_id 有值 → STORES + 关联表
UPDATE announcements SET scope_type = 'STORES' WHERE store_id IS NOT NULL;
INSERT INTO announcement_stores (announcement_id, store_id)
  SELECT id, store_id FROM announcements WHERE store_id IS NOT NULL;

-- 回填历史署名身份：本迁移之前只有超管可发布
UPDATE announcements SET created_by_title = '总部 · 超级管理员'
  WHERE created_by_title = '' AND created_by IS NOT NULL;
