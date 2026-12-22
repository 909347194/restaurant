-- 本地开发初始化：主库 restaurant 由 POSTGRES_DB 创建，测试库与空间/向量扩展在这里补齐。
-- 仅首次创建数据卷时执行；重建数据请删除 restaurant_pgdata 卷后再启动。

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS vector;

SELECT 'CREATE DATABASE restaurant_test OWNER restaurant'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'restaurant_test')\gexec

\connect restaurant_test
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS vector;
