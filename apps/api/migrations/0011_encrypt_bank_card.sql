-- 工资卡号字段级加密：密文为 "v1:" + base64(iv+tag+ciphertext)，19 位卡号密文约 50 字符，
-- 原 varchar(32) 装不下，扩到 128。varchar 扩长只改元数据，不重写表数据。
-- 历史明文数据由应用层 decryptField 无前缀原样返回，被更新时自然转密文，无需 backfill。
ALTER TABLE employees ALTER COLUMN bank_card_no TYPE varchar(128);
