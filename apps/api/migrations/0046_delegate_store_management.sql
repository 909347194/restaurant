-- 0045：把考勤复核、采购入库、库存盘点下放给经理与厨师长。
-- 口径（2026-12-21 用户确认）：退款/免单与日结锁定/反结仍只属超管 + 店长；
-- 考勤复核（attendance:manage）、采购建单/审核/读（stock:purchase:write/read）、
-- 盘点调整（stock:adjust:write）下放给门店管理层。
-- 考勤管理副厨师长不直接授予（经 role_inherits 继承厨师长）；库存三码在 PAGE_ACCESS 里含副厨师长，直授保持与 seed 等价。
-- 与 shared ROLE_DIRECT_PERMISSIONS / PAGE_ACCESS 同步；ON CONFLICT DO NOTHING 保留管理员在配置表里做过的调整。
INSERT INTO role_permissions (role, permission) VALUES
  ('MANAGER', 'attendance:manage'),
  ('HEAD_CHEF', 'attendance:manage'),
  ('MANAGER', 'stock:purchase:read'),
  ('HEAD_CHEF', 'stock:purchase:read'),
  ('MANAGER', 'stock:purchase:write'),
  ('HEAD_CHEF', 'stock:purchase:write'),
  ('MANAGER', 'stock:adjust:write'),
  ('HEAD_CHEF', 'stock:adjust:write'),
  ('DEPUTY_HEAD_CHEF', 'stock:purchase:read'),
  ('DEPUTY_HEAD_CHEF', 'stock:purchase:write'),
  ('DEPUTY_HEAD_CHEF', 'stock:adjust:write')
ON CONFLICT (role, permission) DO NOTHING;
