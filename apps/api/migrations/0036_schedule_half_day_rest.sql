-- 0036：排班口径修正——正常上班都是「全天」，特殊的是休息（休上午 / 休下午 / 休一天）
-- 背景：餐饮行业按天排班，不存在把一整天切成早/中/晚班各上一段；一天拆成上午段 + 下午段，
--       上班日默认全天在岗；休息可以只休上午、只休下午或休一整天。
-- 说明：0035 曾用 MORNING/MIDDLE/EVENING/REST，这里就地迁移旧数据并替换约束（可重复执行）。
ALTER TABLE employee_schedules DROP CONSTRAINT IF EXISTS chk_employee_schedules_shift;
ALTER TABLE employee_schedules DROP CONSTRAINT IF EXISTS chk_employee_schedules_time_pair;

-- 旧数据迁移：原「休」→ 休一天（REST_FULL）；原早/中/晚班 → 全天（FULL）
UPDATE employee_schedules SET shift_code = 'REST_FULL' WHERE shift_code = 'REST';
UPDATE employee_schedules SET shift_code = 'FULL'
  WHERE shift_code IN ('MORNING', 'MIDDLE', 'EVENING');

-- 按新模板回填在岗区间快照：全天 09:30–21:30；休上午只上下午段 16:30–21:30；休下午只上上午段 09:30–14:00
UPDATE employee_schedules
  SET start_time = '09:30', end_time = '21:30'
  WHERE shift_code = 'FULL';
UPDATE employee_schedules
  SET start_time = '16:30', end_time = '21:30'
  WHERE shift_code = 'REST_AM';
UPDATE employee_schedules
  SET start_time = '09:30', end_time = '14:00'
  WHERE shift_code = 'REST_PM';
UPDATE employee_schedules
  SET start_time = NULL, end_time = NULL
  WHERE shift_code = 'REST_FULL';

ALTER TABLE employee_schedules
  ADD CONSTRAINT chk_employee_schedules_shift
  CHECK (shift_code IN ('FULL', 'REST_AM', 'REST_PM', 'REST_FULL'));

ALTER TABLE employee_schedules
  ADD CONSTRAINT chk_employee_schedules_time_pair
  CHECK (
    (shift_code = 'REST_FULL' AND start_time IS NULL AND end_time IS NULL)
    OR (shift_code <> 'REST_FULL' AND start_time IS NOT NULL AND end_time IS NOT NULL)
  );