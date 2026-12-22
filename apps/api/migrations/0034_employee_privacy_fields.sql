-- 0034：员工档案隐私字段扩充（微信 / 邮箱 / 身份证号 / 现住址 / 紧急联系人）
--
-- 隐私分级：以下字段与既有 phone / bank_card_no / bank_name / monthly_salary 同属
-- 「仅本人、超级管理员、财务可见」的隐私信息（清单见 @restaurant/shared EMPLOYEE_PRIVACY_FIELDS）。
-- 访问控制由接口层保证，不靠列级权限：
--   - 超管列表 GET /employees 只回脱敏摘要（*Masked），详情才明文；
--   - GET /employees/me 零参数只看自己；
--   - GET /employees/payroll-roster 供财务/超管按门店数据范围只读。
--
-- 存储口径：
--   - id_card_no 与 bank_card_no 同级：AES-256-GCM 字段级加密，密文 "v1:" + base64(iv+tag+ct)，
--     18 位身份证密文约 64 字符，留余量取 varchar(128)；接口层解密后返回明文。
--   - wechat / email / address / emergency_contact_* 为普通文本，不做唯一约束
--     （微信号/邮箱可能多人共用或为空；手机号才作为登录标识保留唯一约束）。

ALTER TABLE employees ADD COLUMN IF NOT EXISTS wechat varchar(64);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS email varchar(128);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS id_card_no varchar(128);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS address varchar(200);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS emergency_contact_name varchar(32);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS emergency_contact_phone varchar(20);

COMMENT ON COLUMN employees.wechat IS '微信号（隐私，仅本人/超管/财务可见；列表脱敏）';
COMMENT ON COLUMN employees.email IS '电子邮箱（隐私，仅本人/超管/财务可见；列表不返回）';
COMMENT ON COLUMN employees.id_card_no IS '身份证号（隐私，AES-256-GCM 密文 v1:...；仅本人/超管/财务可见）';
COMMENT ON COLUMN employees.address IS '现居住址（隐私，仅本人/超管/财务可见）';
COMMENT ON COLUMN employees.emergency_contact_name IS '紧急联系人姓名（隐私，与电话成对填写）';
COMMENT ON COLUMN employees.emergency_contact_phone IS '紧急联系人电话（隐私，与姓名成对填写）';