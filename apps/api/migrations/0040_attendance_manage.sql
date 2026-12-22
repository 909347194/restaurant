-- 考勤管理端（M4 补口）：补卡与复核留痕。
-- 补卡 = 店长给漏打卡员工补上上班/下班卡（来源记 MANUAL，原因落 patch_reason）；
-- 复核 = 店长对「未排班打卡 / 休息日打卡 / 未做距离校验」等异常记录点确认。
-- 复核人姓名做快照（不联表），与门店群发送人、公告发布人同一写法：员工改名后历史仍按当时身份展示。
ALTER TABLE attendance_records
  ADD COLUMN IF NOT EXISTS patched_by UUID REFERENCES employees(id),
  ADD COLUMN IF NOT EXISTS patched_by_name VARCHAR(32),
  ADD COLUMN IF NOT EXISTS patched_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS patch_reason VARCHAR(200),
  ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES employees(id),
  ADD COLUMN IF NOT EXISTS reviewed_by_name VARCHAR(32),
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;

-- 管理端看板按 (store_id, work_date) 查，0037 已有 idx_attendance_records_store_date，无需新索引。