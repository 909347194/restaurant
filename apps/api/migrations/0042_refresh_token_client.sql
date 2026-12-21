-- access token 来源标记（硬拦 web 写门店菜品）：refresh token 会话家族记录登录客户端来源。
-- 登录时 client=desktop-cashier（收银台桌面端）的家族，其登录 / 刷新签发的 access token 带
-- `src: "desktop-workbench"` 声明；web 登录家族为 web（缺省），签发的令牌不带该声明。
ALTER TABLE refresh_tokens
  ADD COLUMN client text NOT NULL DEFAULT 'web';

ALTER TABLE refresh_tokens
  ADD CONSTRAINT refresh_tokens_client_check CHECK (client IN ('web', 'desktop-cashier'));
