-- 0050：考勤权限拆分——写（attendance:manage）只归门店；总部职能域改持只读（attendance:read）。
-- 口径（2026-12-22 用户确认）：管理端不写入、不介入考勤（不补卡、不复核），但可以查看、查询（看板 / 工时汇总）。
-- 补卡 / 复核归门店：店长 / 经理 / 厨师长（副厨师长经 role_inherits 继承厨师长获得）。
--
-- shared 的 buildDirectPermissions 已同步（attendance:read 授予 HQ_ROLE_CODES，attendance:manage 去掉超管），
-- 但 seedRbacConfig 只做「缺什么补什么」的增量插入，不会删除既有授权行，
-- 故历史库需显式删除超管的 attendance:manage，并补上总部职能域的 attendance:read。
-- 账号级 grant（管理员显式配置）不在本次收口范围，留待权限配置页人工回收。
-- 迁移后执行一次 `pnpm -F @restaurant/api run db:seed`（seedRbacConfig 无条件 bump rbac:version），
-- 让在线实例的权限缓存立刻失效；否则要等缓存 TTL 过期才生效。
DELETE FROM role_permissions
WHERE role = 'SUPER_ADMIN' AND permission = 'attendance:manage';

INSERT INTO role_permissions (role, permission) VALUES
  ('SUPER_ADMIN', 'attendance:read'),
  ('FINANCE', 'attendance:read')
ON CONFLICT (role, permission) DO NOTHING;
