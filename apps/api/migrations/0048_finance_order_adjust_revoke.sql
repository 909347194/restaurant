-- 0048：售后调整权限收口——移除财务角色的管理端售后写通道。
-- 口径（2026-12-21 用户确认）：财务回归只读账务核对（报表/渠道结算单），
-- 售后调整（order:adjust:write）仅超管持有；门店现场售后走收银台通道
-- （pos:cashier:write + pos:refund:write / pos:void:write），不受本次收口影响。
--
-- shared 的 PAGE_ACCESS.orderAdjustments 已同步改为仅 SUPER_ADMIN，
-- 但 seedRbacConfig 只做「缺什么补什么」的增量插入，不会删除既有授权行，
-- 故历史库需显式删除财务角色的该授权；账号级 grant（管理员显式配置）不在本次收口范围。
DELETE FROM role_permissions
WHERE role = 'FINANCE' AND permission = 'order:adjust:write';
