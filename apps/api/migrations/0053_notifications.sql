-- 0053：站内通知 + 设备推送令牌（通知触达 P0，设计见 docs/design/2026-12-22-移动端通知触达设计.md）
-- 口径：只落「与我相关」的业务通知（排班变动 / 补卡 / 复核 / 公告），每条通知可单独标已读；
-- 远程推送是尽力而为的旁路（Expo Push），失败不回滚业务、不阻断主流程。
CREATE TABLE IF NOT EXISTS notifications (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  type        VARCHAR(32) NOT NULL,
  title       VARCHAR(80) NOT NULL,
  body        VARCHAR(300) NOT NULL DEFAULT '',
  data        JSONB NOT NULL DEFAULT '{}'::jsonb,
  read_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_notifications_type CHECK (
    type IN ('SCHEDULE_CHANGED', 'ATTENDANCE_PATCHED', 'ATTENDANCE_REVIEWED', 'ANNOUNCEMENT_PUBLISHED')
  )
);
-- 列表（按时间倒序）与未读数（只扫未读部分）各一条索引
CREATE INDEX IF NOT EXISTS idx_notifications_employee_created
  ON notifications (employee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_employee_unread
  ON notifications (employee_id) WHERE read_at IS NULL;

-- 设备推送令牌：一个员工可登录多台设备；同一令牌只归一个员工（换人登录时归属改到新员工）
CREATE TABLE IF NOT EXISTS device_tokens (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  token       TEXT NOT NULL UNIQUE,
  platform    VARCHAR(16) NOT NULL DEFAULT 'unknown',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_device_tokens_platform CHECK (platform IN ('ios', 'android', 'unknown'))
);
CREATE INDEX IF NOT EXISTS idx_device_tokens_employee ON device_tokens (employee_id);
