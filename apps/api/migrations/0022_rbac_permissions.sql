-- 0022：RBAC 动态权限集配置表
-- 角色编码用文本存（与 shared 的 RoleCode / ALL_ROLE_CODES 对齐），权限码统一 resource:action 格式。
-- 有效权限集 = 直接授权 ∪ 所有父角色权限；配置时算好、请求时 O(1) Set 命中（《系统架构设计》7.3）。

-- 直接授权：某个角色被显式授予某个权限码
CREATE TABLE IF NOT EXISTS role_permissions (
  role       varchar(32) NOT NULL,
  permission varchar(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (role, permission)
);

-- 继承关系：child 继承 parent 的全部权限（RBAC1）。
-- 店长用多条边汇聚所有门店角色（等价于动态并集）；副厨师长继承厨师长。
CREATE TABLE IF NOT EXISTS role_inherits (
  child  varchar(32) NOT NULL,
  parent varchar(32) NOT NULL,
  PRIMARY KEY (child, parent),
  CONSTRAINT chk_rbac_no_self_inherit CHECK (child <> parent)
);

-- 无 FK 到 employees：角色是枚举字符串，不是行引用；合法性由 shared 的 ALL_ROLE_CODES 在应用层校验。
CREATE INDEX IF NOT EXISTS idx_role_permissions_role ON role_permissions (role);
CREATE INDEX IF NOT EXISTS idx_role_inherits_child ON role_inherits (child);
