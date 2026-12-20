-- 0035：员工排班（按天班次：早/中/晚/休）
-- 口径（用户 2026-12-21 确认）：每人每天最多一条排班；「休」= 管理者直接排休；
-- 班次起止时间随排班行快照（start_time/end_time），之后调整 shared 模板不影响历史考勤判定。
-- 维护权限：店长 / 厨师长（schedule:manage，副厨师长经角色继承获得）；普通员工只能读本人排班。
CREATE TABLE IF NOT EXISTS employee_schedules (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  employee_id     UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  work_date       DATE NOT NULL,
  shift_code      VARCHAR(16) NOT NULL,
  start_time      VARCHAR(5),
  end_time        VARCHAR(5),
  note            VARCHAR(100),
  created_by      UUID REFERENCES employees(id),
  updated_by      UUID REFERENCES employees(id),
  updated_by_name VARCHAR(32) NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_employee_schedules_shift
    CHECK (shift_code IN ('MORNING', 'MIDDLE', 'EVENING', 'REST')),
  CONSTRAINT chk_employee_schedules_time_pair
    CHECK (
      (shift_code = 'REST' AND start_time IS NULL AND end_time IS NULL)
      OR (shift_code <> 'REST' AND start_time IS NOT NULL AND end_time IS NOT NULL)
    )
);

-- 每人每天唯一：批量写用 ON CONFLICT (employee_id, work_date) DO UPDATE
CREATE UNIQUE INDEX IF NOT EXISTS uq_employee_schedules_emp_date
  ON employee_schedules (employee_id, work_date);
-- 门店日历范围查询（管理者）：按门店 + 日期区间
CREATE INDEX IF NOT EXISTS idx_employee_schedules_store_date
  ON employee_schedules (store_id, work_date);

-- 新权限码 schedule:manage 授给 超管 / 店长 / 厨师长（与 shared ROLE_DIRECT_PERMISSIONS 同步；
-- 副厨师长不直接授予，运行时经 role_inherits 继承厨师长已持有该权限）。
INSERT INTO role_permissions (role, permission) VALUES
  ('SUPER_ADMIN', 'schedule:manage'),
  ('STORE_MANAGER', 'schedule:manage'),
  ('HEAD_CHEF', 'schedule:manage')
ON CONFLICT (role, permission) DO NOTHING;