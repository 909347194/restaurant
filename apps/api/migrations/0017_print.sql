-- 0017：打印任务管理（任务 B，方案见 docs/design/2026-12-19-打印任务管理技术方案.md）。
-- 云端只生成任务并下发，不直连门店硬件；门店 Electron 落地执行并回执。
-- 状态机 PENDING -> SENT -> PRINTED / UNKNOWN / FAILED；结果未知禁止自动重试，交管理后台人工确认补打。

-- 打印设备配置：门店 -> 常开电脑(client_id) -> 打印机(code/kind)。
CREATE TABLE IF NOT EXISTS print_printers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id),
  code        varchar(40) NOT NULL,
  name        varchar(64) NOT NULL,
  kind        varchar(16) NOT NULL,
  host        varchar(128),
  port        integer,
  profile     varchar(40),
  client_id   varchar(64),
  status      varchar(16) NOT NULL DEFAULT 'ENABLED',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_print_printer_store_code UNIQUE (store_id, code),
  CONSTRAINT chk_print_printer_kind CHECK (kind in ('FRONT','KITCHEN','LABEL')),
  CONSTRAINT chk_print_printer_status CHECK (status in ('ENABLED','DISABLED'))
);
CREATE INDEX IF NOT EXISTS idx_print_printers_store ON print_printers (store_id);
CREATE INDEX IF NOT EXISTS idx_print_printers_client ON print_printers (client_id);

-- 打印任务：task_no 为全局幂等键（客户端本地去重），root_task_id 链接补打链。
CREATE SEQUENCE IF NOT EXISTS print_task_no_seq START 1;

CREATE TABLE IF NOT EXISTS print_tasks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_no       varchar(48) NOT NULL UNIQUE,
  store_id      uuid NOT NULL REFERENCES stores(id),
  printer_id    uuid NOT NULL REFERENCES print_printers(id),
  biz_type      varchar(24) NOT NULL,
  biz_no        varchar(48) NOT NULL,
  template_id   varchar(64) NOT NULL,
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,
  status        varchar(16) NOT NULL DEFAULT 'PENDING',
  attempt       integer NOT NULL DEFAULT 1,
  retry_count   integer NOT NULL DEFAULT 0,
  max_retry     integer NOT NULL DEFAULT 3,
  root_task_id  uuid REFERENCES print_tasks(id),
  last_error    varchar(300),
  dispatched_at timestamptz,
  ack_at        timestamptz,
  printed_at    timestamptz,
  operator_id   uuid REFERENCES employees(id),
  operator_name varchar(32),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_print_task_status CHECK (status in ('PENDING','SENT','PRINTED','UNKNOWN','FAILED')),
  CONSTRAINT chk_print_task_attempt CHECK (attempt > 0),
  CONSTRAINT chk_print_task_retry CHECK (retry_count >= 0)
);
CREATE INDEX IF NOT EXISTS idx_print_tasks_store_status ON print_tasks (store_id, status);
CREATE INDEX IF NOT EXISTS idx_print_tasks_biz_no ON print_tasks (biz_no);
CREATE INDEX IF NOT EXISTS idx_print_tasks_created_at ON print_tasks (created_at);
-- 重连补发/超时扫描：只捞 PENDING / SENT
CREATE INDEX IF NOT EXISTS idx_print_tasks_pending ON print_tasks (status, created_at) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_print_tasks_sent ON print_tasks (dispatched_at) WHERE status = 'SENT';

-- 状态流转审计：供补打审批与人工确认追溯。
CREATE TABLE IF NOT EXISTS print_task_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id     uuid NOT NULL REFERENCES print_tasks(id) ON DELETE CASCADE,
  from_status varchar(16),
  to_status   varchar(16) NOT NULL,
  reason      varchar(300),
  actor       varchar(64),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_print_task_events_task ON print_task_events (task_id, created_at);

COMMENT ON COLUMN print_tasks.task_no IS '全局幂等键，格式 PT-YYYYMMDD-6位序号；门店端据此本地去重';
COMMENT ON COLUMN print_tasks.root_task_id IS '补打链：指向最初任务；补打生成新任务而非复用 task_no';
COMMENT ON COLUMN print_tasks.status IS 'PENDING待下发/SENT已下发/PRINTED已打印/UNKNOWN结果未知/FAILED失败待人工';
