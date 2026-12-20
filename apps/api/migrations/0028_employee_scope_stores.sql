-- 0028：总部职能（财务）指定门店范围白名单
-- 财务默认全店只读；配置 scope_store_ids 后仅能访问白名单内门店。
-- 关键：scope 逻辑对白名单财务返回 crossStore=false，否则仓储层会绕过 storeIds 过滤查全部，白名单形同虚设。
-- 超管始终全店，白名单对其不生效；白名单仅对财务有意义。
ALTER TABLE employees
  ADD COLUMN IF NOT EXISTS scope_store_ids uuid[];

COMMENT ON COLUMN employees.scope_store_ids IS
  '财务等总部职能的可见门店白名单；NULL 或空数组表示不限制（沿用全店只读）';
