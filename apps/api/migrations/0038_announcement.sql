-- 0038：员工公告（只在 Web 管理后台发布 → 员工 App 群聊顶部时效悬浮条 + 公告列表只读）
-- 口径（用户 2026-12-21 确认）：
--   * 仅 Web 管理后台可发（announcement:publish，默认只授超管；店长/厨师长不能发）；
--   * 每条公告必带生效时间窗 start_at ~ end_at，过期自动消失（服务端按当前时间过滤，不靠客户端定时）；
--   * store_id 为 NULL = 全部门店；有值只对该门店员工可见；
--   * 撤回 = revoked_at 置为当前时间，立即消失（不物理删除，保留审计）。
CREATE TABLE IF NOT EXISTS announcements (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NULL = 全部门店
  store_id         UUID REFERENCES stores(id) ON DELETE CASCADE,
  title            VARCHAR(60) NOT NULL,
  body             VARCHAR(2000) NOT NULL,
  start_at         TIMESTAMPTZ NOT NULL,
  end_at           TIMESTAMPTZ NOT NULL,
  revoked_at       TIMESTAMPTZ,
  created_by       UUID REFERENCES employees(id),
  created_by_name  VARCHAR(32) NOT NULL DEFAULT '',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_announcements_window CHECK (end_at > start_at),
  CONSTRAINT chk_announcements_title CHECK (length(btrim(title)) > 0),
  CONSTRAINT chk_announcements_body CHECK (length(btrim(body)) > 0)
);

-- 员工端「当前生效」：按时间窗 + 门店过滤，倒序取最新
CREATE INDEX IF NOT EXISTS idx_announcements_window
  ON announcements (start_at, end_at) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_announcements_store
  ON announcements (store_id, created_at DESC);

-- 已读回执：一人一公告一条（重复标记幂等 ON CONFLICT DO NOTHING）
CREATE TABLE IF NOT EXISTS announcement_reads (
  announcement_id  UUID NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  employee_id      UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  read_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (announcement_id, employee_id)
);

CREATE INDEX IF NOT EXISTS idx_announcement_reads_employee
  ON announcement_reads (employee_id, announcement_id);

-- 新权限码 announcement:publish 只授超管（与 shared ROLE_DIRECT_PERMISSIONS 同步；
-- 已有库补授权，其他角色即使被错误插入也不会默认获得，需显式配置）。
INSERT INTO role_permissions (role, permission) VALUES
  ('SUPER_ADMIN', 'announcement:publish')
ON CONFLICT (role, permission) DO NOTHING;