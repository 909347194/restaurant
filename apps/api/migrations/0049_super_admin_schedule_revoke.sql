-- 0049：排班管理权限收口——超管不再持有 schedule:manage。
-- 口径（2026-12-22 用户确认）：排班就是店长与厨师长的工作（副厨师长经 role_inherits 继承厨师长），
-- 超管属总部职能域、不绑定门店，不做店内排班。
--
-- shared 的 buildDirectPermissions 已同步去掉 SUPER_ADMIN，但 seedRbacConfig 只做
-- 「缺什么补什么」的增量插入，不会删除既有授权行，故历史库需显式删除超管的该授权；
-- 账号级 grant（管理员显式配置）不在本次收口范围，留待权限配置页人工回收。
-- 迁移后执行一次 `pnpm -F @restaurant/api run db:seed`（seedRbacConfig 无条件 bump rbac:version），
-- 让在线实例的权限缓存立刻失效；否则要等缓存 TTL 过期才生效。
DELETE FROM role_permissions
WHERE role = 'SUPER_ADMIN' AND permission = 'schedule:manage';
