-- refresh token 重放检测：为会话引入 family（家族）概念。
-- 同一家族内的 token 由登录签发、刷新轮换；若已吊销的旧 token 再次被使用，
-- 判定为令牌被盗重放，立即吊销整个家族的所有会话，迫使攻击者与真实用户一起重新登录。
ALTER TABLE refresh_tokens
  ADD COLUMN family_id uuid NOT NULL DEFAULT gen_random_uuid();

CREATE INDEX idx_refresh_tokens_family ON refresh_tokens (family_id);
