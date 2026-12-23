import { describe, expect, it } from "vitest";
import type { StoreChatMessage, StoreChatVoiceMessage } from "@restaurant/shared";

import {
  base64ToBytes,
  chatImageCacheKey,
  computeChatImageDisplaySize,
  formatRecordingClock,
  formatVoiceSeconds,
  mergeChatFeed,
  pendingLocalMessages,
  type StoreChatLocalMessage,
  originalMimeFromUri,
  resolveChatMediaUrl,
  upsertVoiceMessage,
  voiceFileExtension,
} from "@/src/modules/chat/lib/chat-media";

/**
 * 门店群媒体纯函数测试（语音/图片/消息合并）：
 * 这些函数决定语音播放字节完整性、图片地址拼接与消息时间顺序，算错会直接导致真机播放失败/顺序错乱。
 */
describe("聊天媒体 URL 解析", () => {
  it("图片缓存键剥离短时签名 query/hash，同一文件跨签名稳定命中", () => {
    expect(
      chatImageCacheKey("https://api.example.com/uploads/chat/abc.jpg?exp=1&sig=xxx"),
    ).toBe("https://api.example.com/uploads/chat/abc.jpg");
    expect(
      chatImageCacheKey("https://api.example.com/uploads/chat/abc.jpg?exp=2&sig=yyy#frag"),
    ).toBe("https://api.example.com/uploads/chat/abc.jpg");
  });

  it("服务端相对路径按 API 根地址补全", () => {
    expect(resolveChatMediaUrl("/uploads/chat/a.jpg", "http://172.27.177.5:3000/api/v1")).toBe(
      "http://172.27.177.5:3000/uploads/chat/a.jpg",
    );
    expect(resolveChatMediaUrl("uploads/chat/a.jpg", "http://localhost:3000/api/v1/")).toBe(
      "http://localhost:3000/uploads/chat/a.jpg",
    );
  });

  it("本地/绝对/data URI 原样返回，空值返回 null", () => {
    expect(resolveChatMediaUrl("file:///tmp/a.jpg", "http://localhost:3000/api/v1")).toBe(
      "file:///tmp/a.jpg",
    );
    expect(resolveChatMediaUrl("https://cdn.example.com/a.jpg", "http://localhost:3000")).toBe(
      "https://cdn.example.com/a.jpg",
    );
    expect(resolveChatMediaUrl(null, "http://localhost:3000")).toBeNull();
    expect(resolveChatMediaUrl("", "http://localhost:3000")).toBeNull();
  });
});

describe("语音辅助函数", () => {
  it("Base64 解码为原始字节（含 1/2 字节 padding）", () => {
    expect(Array.from(base64ToBytes("AAEC/w=="))).toEqual([0, 1, 2, 255]);
    expect(Array.from(base64ToBytes("SGVsbG8="))).toEqual(Array.from(new TextEncoder().encode("Hello")));
    expect(Array.from(base64ToBytes("AQ=="))).toEqual([1]);
    expect(Array.from(base64ToBytes(""))).toEqual([]);
  });

  it("秒数文案按四舍五入且最短 1″；录音计时器按 mm:ss", () => {
    expect(formatVoiceSeconds(0)).toBe("1″");
    expect(formatVoiceSeconds(700)).toBe("1″");
    expect(formatVoiceSeconds(1400)).toBe("1″");
    expect(formatVoiceSeconds(1500)).toBe("2″");
    expect(formatVoiceSeconds(15400)).toBe("15″");
    expect(formatRecordingClock(0)).toBe("00:00");
    expect(formatRecordingClock(9_600)).toBe("00:09");
    expect(formatRecordingClock(15_000)).toBe("00:15");
    expect(formatRecordingClock(65_000)).toBe("01:05");
  });

  it("MIME 对应缓存扩展名：m4a / webm", () => {
    expect(voiceFileExtension("audio/mp4")).toBe(".m4a");
    expect(voiceFileExtension("audio/x-m4a")).toBe(".m4a");
    expect(voiceFileExtension("audio/webm")).toBe(".webm");
  });
});

describe("图片气泡展示尺寸", () => {
  it("按原图比例缩进最大框（横图受宽度约束、竖图受高度约束）", () => {
    expect(computeChatImageDisplaySize(4000, 3000)).toEqual({ width: 196, height: 147 });
    expect(computeChatImageDisplaySize(1000, 2000)).toEqual({ width: 120, height: 240 });
  });

  it("小图不放大、超宽长条短边保底 88px；缺失尺寸有默认比例", () => {
    const small = computeChatImageDisplaySize(120, 90);
    expect(small.width).toBeLessThanOrEqual(120);
    expect(small.height).toBeLessThanOrEqual(90);
    const panorama = computeChatImageDisplaySize(4000, 600);
    expect(panorama.width).toBe(196);
    expect(panorama.height).toBeGreaterThanOrEqual(88);
    const fallback = computeChatImageDisplaySize(null, null);
    expect(fallback.width).toBeGreaterThan(0);
    expect(fallback.height).toBeGreaterThan(0);
  });
});

describe("图片原图上传格式判断", () => {
  it("JPEG/PNG/WebP 直接按本地原文件上传；HEIC/无后缀返回 null 走原尺寸转码", () => {
    expect(originalMimeFromUri("file:///tmp/photo.jpg")).toBe("image/jpeg");
    expect(originalMimeFromUri("file:///tmp/photo.JPEG?x=1")).toBe("image/jpeg");
    expect(originalMimeFromUri("file:///tmp/photo.png")).toBe("image/png");
    expect(originalMimeFromUri("file:///tmp/photo.webp")).toBe("image/webp");
    expect(originalMimeFromUri("file:///tmp/photo.heic")).toBeNull();
    expect(originalMimeFromUri("content://media/external/images/media/123")).toBeNull();
  });
});

function textMessage(overrides: Partial<StoreChatMessage> = {}): StoreChatMessage {
  return {
    id: "text-1",
    storeId: "store-1",
    senderId: "u1",
    senderName: "张三",
    senderRoles: [],
    kind: "TEXT",
    content: "你好",
    imageUrl: null,
    imageWidth: null,
    imageHeight: null,
    originalUrl: null,
    clientMsgId: "client-0001",
    createdAt: "2026-12-22T10:00:00.000Z",
    ...overrides,
  };
}

function voiceMessage(overrides: Partial<StoreChatVoiceMessage> = {}): StoreChatVoiceMessage {
  return {
    id: "voice-1",
    storeId: "store-1",
    senderId: "u2",
    senderName: "李四",
    senderRoles: [],
    clientMsgId: "voice-client-0001",
    createdAt: "2026-12-22T10:00:01.000Z",
    durationMs: 2000,
    mimeType: "audio/mp4",
    audioBase64: "AAAA",
    ...overrides,
  };
}

describe("语音内存消息合并与消息流排序", () => {
  it("同 id 或同 clientMsgId 替换（ack 回执替换乐观气泡），不产生重复", () => {
    const optimistic = voiceMessage({ id: "pending-client-1", clientMsgId: "client-1" });
    const list1 = upsertVoiceMessage([], optimistic);
    expect(list1).toHaveLength(1);
    const confirmed = voiceMessage({ id: "voice-uuid-1", clientMsgId: "client-1" });
    const list2 = upsertVoiceMessage(list1, confirmed);
    expect(list2).toHaveLength(1);
    expect(list2[0]?.id).toBe("voice-uuid-1");
    const unrelated = voiceMessage({ id: "voice-uuid-2", clientMsgId: "client-2" });
    expect(upsertVoiceMessage(list2, unrelated)).toHaveLength(2);
  });

  it("文字/图片消息与语音内存消息按 createdAt 正序合并，同毫秒稳定排序", () => {
    const feed = mergeChatFeed(
      [
        textMessage({ id: "text-2", createdAt: "2026-12-22T10:00:02.000Z", content: "后" }),
        textMessage({ id: "text-1", createdAt: "2026-12-22T10:00:00.000Z", content: "前" }),
      ],
      [
        voiceMessage({ id: "voice-1", createdAt: "2026-12-22T10:00:01.000Z" }),
        voiceMessage({ id: "voice-0", createdAt: "2026-12-22T10:00:00.000Z" }),
      ],
    );
    expect(feed.map((item) => item.id)).toEqual(["text-1", "voice-0", "voice-1", "text-2"]);
    expect(feed.map((item) => item.feedKind)).toEqual(["text", "voice", "voice", "text"]);
  });

  it("本地未确认消息按 id / clientMsgId 与服务端消息去重，失败气泡继续保留", () => {
    const failed: StoreChatLocalMessage = {
      ...textMessage({ id: "pending-c2", clientMsgId: "c2", content: "断网失败" }),
      localStatus: "failed",
      localError: "网络异常",
    };
    const sending: StoreChatLocalMessage = {
      ...textMessage({ id: "pending-c3", clientMsgId: "c3", content: "发送中" }),
      localStatus: "sending",
    };
    const confirmedServer = textMessage({ id: "server-1", clientMsgId: "c1", content: "已落库" });
    const echoServer = textMessage({ id: "server-2", clientMsgId: "c3", content: "发送中" });
    const pending = pendingLocalMessages(
      [confirmedServer, echoServer],
      [
        { ...textMessage({ id: "pending-c1", clientMsgId: "c1" }), localStatus: "sending" },
        failed,
        sending,
      ],
    );
    expect(pending.map((message) => message.clientMsgId)).toEqual(["c2"]);
    expect(pending[0]?.localStatus).toBe("failed");
  });
});
