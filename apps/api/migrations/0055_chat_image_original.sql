-- 门店群图片：聊天展示上传压缩图（image_url），长按保存相册使用原图（original_url，JPEG/PNG/WebP）。
-- 原图由客户端在消息发送成功后后台上传；未上传时保存相册回退到压缩图。原图与压缩图共用同一保留期清理。
ALTER TABLE store_chat_messages
  ADD COLUMN original_url varchar(500);