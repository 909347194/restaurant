-- 0051：考勤权限按职能收口——考勤由门店管理；读 / 写两枚码都只归门店管理层，总部职能域当前不持考勤权限。
--
-- 背景：0050 把 attendance:read 授给了 SUPER_ADMIN / FINANCE。2026-12-22 用户口径：
-- 「考勤由门店管理，管理端应该按职能负责，但暂时没有该职能」——
-- - 管理端现有总部角色（超管 / 财务）不是考勤职能，收回 attendance:read 与 attendance:manage；
-- - 门店管理层（店长 / 经理 / 厨师长）读 / 写两枚码都持有（读 attendance:read、写 attendance:manage，语义正交；
--   副厨师长经 role_inherits 继承厨师长获得）；
-- - 未来总部「人事」等考勤职能角色落地时，再按职能授予 attendance:read（shared buildDirectPermissions 已同步，
--   管理端「考勤查询」页准入 = attendance:read ∧ 总部职能域，届时自动可见）。
-- 迁移后执行一次 `pnpm -F @restaurant/api run db:seed`（seedRbacConfig 无条件 bump rbac:version），
-- 让在线实例的权限缓存立刻失效；否则要等缓存 TTL 过期才生效。
DELETE FROM role_permissions
WHERE permission IN ('attendance:manage', 'attendance:read')
  AND role NOT IN ('STORE_MANAGER', 'MANAGER', 'HEAD_CHEF');

INSERT INTO role_permissions (role, permission) VALUES
  ('STORE_MANAGER', 'attendance:read'),
  ('MANAGER', 'attendance:read'),
  ('HEAD_CHEF', 'attendance:read')
ON CONFLICT (role, permission) DO NOTHING;