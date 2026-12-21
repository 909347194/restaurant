-- 清理冗余索引：uq_agent_msg_seq UNIQUE(conversation_id, seq) 已自带同列 btree 索引，
-- 0033 曾额外创建的 idx_agent_msg_conv_seq 与之完全重复，徒增写放大、无查询收益。
-- 0033 已同步移除该索引的创建语句；本迁移负责清理此前已执行过 0033 的库中的残留。
DROP INDEX IF EXISTS idx_agent_msg_conv_seq;
