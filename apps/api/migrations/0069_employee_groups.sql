-- 0069：门店员工分组（排班页「快捷名单」）
-- 定位：排班页的「显示筛选」——店长 / 厨师长自己圈常用的人（如后厨、前厅），排班时只看这些人的格子；
--       不限制谁能排谁的班，切回「全部」仍可给全店在职员工排班（不做岗位/部门权限收口）。
-- 口径：
-- - 分组归门店，店长与厨师长共用一份；权限沿用 schedule:manage，不新增权限码、不动角色表；
-- - 成员写入时必须是本店在职员工（service 校验）；读取时按 employees.status='ACTIVE' 过滤离职者
--   （成员行不删：离职不丢名单，下次保存时自然把已离职的人清掉）；
-- - 保存按整店整体替换（同一事务删旧建新），不做逐条 CRUD；
-- - 员工被硬删时成员行随外键 CASCADE 清理；分组随门店删除级联清理。
CREATE TABLE IF NOT EXISTS employee_groups (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    UUID NOT NULL REFERENCES stores (id) ON DELETE CASCADE,
  name        VARCHAR(20) NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_by  UUID REFERENCES employees (id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_employee_groups_store_name UNIQUE (store_id, name),
  CONSTRAINT chk_employee_groups_name CHECK (length(btrim(name)) > 0)
);

-- 读取路径：按门店取分组并排序
CREATE INDEX IF NOT EXISTS idx_employee_groups_store_sort
  ON employee_groups (store_id, sort_order);

CREATE TABLE IF NOT EXISTS employee_group_members (
  group_id     UUID NOT NULL REFERENCES employee_groups (id) ON DELETE CASCADE,
  employee_id  UUID NOT NULL REFERENCES employees (id) ON DELETE CASCADE,
  sort_order   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id, employee_id)
);

-- 反向索引：员工硬删时的外键级联检查 / 将来「查某人属于哪些名单」
CREATE INDEX IF NOT EXISTS idx_employee_group_members_employee
  ON employee_group_members (employee_id);