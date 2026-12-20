-- 0033：账号级权限例外（角色基线之上按人配置）
--
-- 模型：有效权限 = (角色有效集 ∪ permission_grants) − permission_revokes。
-- 存数组而不建关联表：authenticate 本来就按主键查 employees，随行取例外可做到鉴权链路零额外查询；
-- 例外规模只有几十个权限码，不需要按权限码反查账号。
--
-- 注意：不落库「有效权限集」。角色矩阵一改就全量失效，落库只会制造第二份真相。
ALTER TABLE employees
  ADD COLUMN IF NOT EXISTS permission_grants text[];

ALTER TABLE employees
  ADD COLUMN IF NOT EXISTS permission_revokes text[];

COMMENT ON COLUMN employees.permission_grants IS
  '账号级额外授予的权限码（角色基线之外）；NULL 或空数组表示不额外授予';
COMMENT ON COLUMN employees.permission_revokes IS
  '账号级收回的权限码（从角色基线里扣减）；NULL 或空数组表示不收回';
