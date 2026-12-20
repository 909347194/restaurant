-- 0026：员工归属扩展到组织节点（多业态数据隔离地基）
-- 1) 0003 建表时 org_units.type 的 CHECK 只允许 HQ/REGION/STORE，
--    CONCEPT 常量虽已定义，但库层会拒绝，先放宽约束让业态节点能落库。
-- 2) 员工新增 org_unit_id：可挂 HQ/CONCEPT/REGION/STORE 任意节点；
--    与老字段 store_id 双轨兼容 —— store_id 优先，为空才用 org_unit_id。
--    注意：总部节点不作为员工归属（服务层拦截），超管/财务天然走全店分支。

ALTER TABLE org_units DROP CONSTRAINT IF EXISTS org_units_type_check;
ALTER TABLE org_units
  ADD CONSTRAINT org_units_type_check
  CHECK (type IN ('HQ', 'CONCEPT', 'REGION', 'STORE'));

ALTER TABLE employees
  ADD COLUMN IF NOT EXISTS org_unit_id uuid REFERENCES org_units(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_employees_org_unit ON employees (org_unit_id);
