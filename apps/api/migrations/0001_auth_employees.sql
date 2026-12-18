-- 0001：员工档案（含登录账户）与登录会话（refresh token）
-- 工号：11 位数字，系统按序列生成（从 10000000001 起递增），全局唯一不可改
CREATE SEQUENCE IF NOT EXISTS employee_no_seq
  START WITH 10000000001
  INCREMENT BY 1
  MINVALUE 10000000001
  MAXVALUE 99999999999;

CREATE TABLE IF NOT EXISTS employees (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_no          char(11) NOT NULL UNIQUE,
  name                 varchar(32) NOT NULL,
  phone                varchar(20) NOT NULL UNIQUE,
  password_hash        text NOT NULL,
  gender               varchar(8) NOT NULL DEFAULT 'UNKNOWN',
  roles                text[] NOT NULL,
  store_id             uuid,
  hire_date            date NOT NULL,
  monthly_salary       numeric(10,2) NOT NULL CHECK (monthly_salary >= 0),
  bank_card_no         varchar(32),
  bank_name            varchar(64),
  remark               text,
  status               varchar(16) NOT NULL DEFAULT 'ACTIVE',
  must_change_password boolean NOT NULL DEFAULT true,
  token_version        integer NOT NULL DEFAULT 0,
  left_date            date,
  created_by           uuid REFERENCES employees(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_employees_status ON employees (status);
CREATE INDEX IF NOT EXISTS idx_employees_store ON employees (store_id);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id   uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,
  token_version integer NOT NULL,
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_employee ON refresh_tokens (employee_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_expires ON refresh_tokens (expires_at);
