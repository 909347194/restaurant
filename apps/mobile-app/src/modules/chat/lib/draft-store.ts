import { Directory, File, Paths } from "expo-file-system";

/**
 * 聊天草稿本地持久化（门店群 / 顾客接待共用）：
 * - 按「账号 + 会话」分文件存纯文本，切页、杀进程后可恢复；
 * - 只存草稿文本，不存消息/图片/语音；退出登录统一清空，避免共享设备残留上一班人的输入；
 * - 落盘失败静默忽略：草稿是增强能力，绝不能影响正常发送。
 */
const DRAFT_DIR_NAME = "chat-drafts";

function draftsDir(): Directory {
  const dir = new Directory(Paths.document, DRAFT_DIR_NAME);
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

function draftFile(key: string): File {
  const safe = key.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120);
  return new File(draftsDir(), `${safe}.txt`);
}

export async function readChatDraft(key: string): Promise<string> {
  try {
    const file = draftFile(key);
    if (!file.exists) return "";
    return await file.text();
  } catch {
    return "";
  }
}

export async function writeChatDraft(key: string, text: string): Promise<void> {
  try {
    const file = draftFile(key);
    if (!text) {
      if (file.exists) file.delete();
      return;
    }
    await file.write(text);
  } catch {
    // 草稿落盘失败只影响崩溃恢复，不阻塞输入
  }
}

export async function removeChatDraft(key: string): Promise<void> {
  try {
    const file = draftFile(key);
    if (file.exists) file.delete();
  } catch {
    // ignore
  }
}

/** 退出登录：清空本机所有聊天草稿（共享设备不残留上一班人的输入） */
export async function clearAllChatDrafts(): Promise<void> {
  try {
    const dir = draftsDir();
    if (dir.exists) dir.delete();
  } catch {
    // ignore
  }
}
