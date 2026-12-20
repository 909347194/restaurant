-- 0037：考勤打卡（标准版）——门店坐标 + 每日考勤记录
-- 口径（2026-12-21 用户确认）：围栏 100 米、按时段判定迟到/早退/缺卡、服务端时间为准、员工不可改。
-- 设计要点：
--   1. 门店坐标挂在 stores（围栏是「店在哪」的事实，全店共用）；未配置为 NULL，打卡不做距离校验并被如实标注；
--   2. attendance_records 一人一天一行（上班卡 + 下班卡同行）：唯一键 (employee_id, work_date)，
--      避免「同一天两条记录」导致工时/迟到口径分裂；两头班分段刷卡本轮不做；
--   3. 排班快照（shift_code / start_time / end_time）随记录落库：之后调整排班模板不影响历史考勤判定；
--   4. 距离与定位精度都留档：便于店长复核 GPS 漂移，不把「0 米」当成事实（未配置坐标时为 NULL）。

-- PostGIS：门店位置与打卡点都按 WGS84（SRID 4326）存成一个点，
-- 距离/围栏判定交给 ST_DWithin / ST_Distance（geography 口径直接是米），不再在 Node 里算 haversine。
CREATE EXTENSION IF NOT EXISTS postgis;

ALTER TABLE stores ADD COLUMN IF NOT EXISTS latitude NUMERIC(9, 6);
ALTER TABLE stores ADD COLUMN IF NOT EXISTS longitude NUMERIC(9, 6);

-- 生成列：经纬度是业务字段（可校验、可读、6 位小数），location 由数据库即时算出，两者不会打架。
-- ST_MakePoint 的参数顺序是 (x=经度, y=纬度)，写反是最常见的坑，这里显式标出来。
ALTER TABLE stores ADD COLUMN IF NOT EXISTS location geometry(Point, 4326)
  GENERATED ALWAYS AS (
    CASE
      WHEN latitude IS NULL OR longitude IS NULL THEN NULL
      ELSE ST_SetSRID(ST_MakePoint(longitude::double precision, latitude::double precision), 4326)
    END
  ) STORED;

-- 空间索引：ST_DWithin 走 GIST；按 geography 查询时 PG 会用它做 bbox 预筛
CREATE INDEX IF NOT EXISTS idx_stores_location ON stores USING GIST (location);

COMMENT ON COLUMN stores.latitude IS '门店纬度（WGS84，考勤围栏基准）；NULL = 未配置围栏';
COMMENT ON COLUMN stores.longitude IS '门店经度（WGS84，考勤围栏基准）；NULL = 未配置围栏';
COMMENT ON COLUMN stores.location IS 'PostGIS 点（SRID 4326，由经纬度生成）：ST_DWithin 围栏判定用';

CREATE TABLE IF NOT EXISTS attendance_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES stores (id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES employees (id) ON DELETE CASCADE,
  -- 日历日（按门店时区 Asia/Shanghai 归属），一天一条
  work_date DATE NOT NULL,
  -- 当天排班快照：未排班为 NULL；REST_FULL 无起止时间
  schedule_shift_code VARCHAR(16),
  schedule_start_time VARCHAR(5),
  schedule_end_time VARCHAR(5),
  -- 上班卡
  clock_in_at TIMESTAMPTZ,
  clock_in_latitude NUMERIC(9, 6),
  clock_in_longitude NUMERIC(9, 6),
  clock_in_distance INTEGER,
  clock_in_accuracy INTEGER,
  clock_in_source VARCHAR(16) NOT NULL DEFAULT 'APP',
  -- 下班卡
  clock_out_at TIMESTAMPTZ,
  clock_out_latitude NUMERIC(9, 6),
  clock_out_longitude NUMERIC(9, 6),
  clock_out_distance INTEGER,
  clock_out_accuracy INTEGER,
  clock_out_source VARCHAR(16),
  -- 判定结果（下班卡落下时定稿；缺卡由读取时按「班次已结束且无下班卡」推导）
  status VARCHAR(24) NOT NULL DEFAULT 'NORMAL',
  late_minutes INTEGER NOT NULL DEFAULT 0,
  early_leave_minutes INTEGER NOT NULL DEFAULT 0,
  -- 打卡当刻的围栏半径快照：之后改口径不影响历史记录的解读
  geofence_radius INTEGER NOT NULL DEFAULT 100,
  note VARCHAR(200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_attendance_status CHECK (
    status IN ('NORMAL', 'LATE', 'EARLY_LEAVE', 'LATE_EARLY_LEAVE', 'MISSING', 'NOT_SCHEDULED', 'REST_DAY')
  ),
  CONSTRAINT chk_attendance_shift CHECK (
    schedule_shift_code IS NULL
    OR schedule_shift_code IN ('FULL', 'REST_AM', 'REST_PM', 'REST_FULL')
  ),
  CONSTRAINT chk_attendance_clock_order CHECK (
    clock_out_at IS NULL OR clock_in_at IS NOT NULL
  ),
  CONSTRAINT chk_attendance_minutes CHECK (late_minutes >= 0 AND early_leave_minutes >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_attendance_records_emp_date
  ON attendance_records (employee_id, work_date);
CREATE INDEX IF NOT EXISTS idx_attendance_records_store_date
  ON attendance_records (store_id, work_date);

-- 打卡点（WGS84 生成列）：审计、将来按「哪个区域的人来打卡」统计时直接可用；
-- 业务判定仍读经纬度与 distance，点列不参与写入。
ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS clock_in_point geometry(Point, 4326)
  GENERATED ALWAYS AS (
    CASE
      WHEN clock_in_latitude IS NULL OR clock_in_longitude IS NULL THEN NULL
      ELSE ST_SetSRID(ST_MakePoint(clock_in_longitude::double precision, clock_in_latitude::double precision), 4326)
    END
  ) STORED;
ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS clock_out_point geometry(Point, 4326)
  GENERATED ALWAYS AS (
    CASE
      WHEN clock_out_latitude IS NULL OR clock_out_longitude IS NULL THEN NULL
      ELSE ST_SetSRID(ST_MakePoint(clock_out_longitude::double precision, clock_out_latitude::double precision), 4326)
    END
  ) STORED;

CREATE INDEX IF NOT EXISTS idx_attendance_records_clock_in_point
  ON attendance_records USING GIST (clock_in_point);

COMMENT ON TABLE attendance_records IS '员工每日考勤（一天一行：上班卡 + 下班卡；服务端时间，员工不可改）';
COMMENT ON COLUMN attendance_records.geofence_radius IS '打卡当刻的围栏半径快照（米）';
COMMENT ON COLUMN attendance_records.clock_in_distance IS '上班卡位置距门店的米数；门店未配置坐标为 NULL（不谎报 0）';
