import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { KdsEmbedSession } from "@restaurant/shared";
import {
  KDS_EMBED_CACHE_MIN_REMAINING_MS,
  clearKdsEmbedSessionCache,
  parseKdsEmbedTicketIdentity,
  readKdsEmbedSessionCache,
  writeKdsEmbedSessionCache,
  type KdsSessionStorageLike,
} from "@/modules/kds/lib/embed-session-store";

class MemoryStorage implements KdsSessionStorageLike {
  private map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
}

function makeTicket(payload: Record<string, unknown>): string {
  const part = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `header.${part}.signature`;
}

function session(expiresAtMs: number, storeId = "store-1"): KdsEmbedSession {
  return {
    token: "embed-token",
    storeId,
    storeName: "光谷店",
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

describe("KDS 内嵌会话缓存（刷新/重载免重新凭证）", () => {
  const now = Date.parse("2026-12-25T10:00:00+08:00");

  it("写入后可读取；清除后为空", () => {
    const storage = new MemoryStorage();
    writeKdsEmbedSessionCache(storage, session(now + 60 * 60_000), "staff-1");
    const record = readKdsEmbedSessionCache(storage, now);
    expect(record?.session.token).toBe("embed-token");
    expect(record?.session.storeId).toBe("store-1");
    expect(record?.subject).toBe("staff-1");

    clearKdsEmbedSessionCache(storage);
    expect(readKdsEmbedSessionCache(storage, now)).toBeNull();
  });

  it("过期或剩余不足 30 秒的缓存自动丢弃，避免恢复后立刻 401", () => {
    const storage = new MemoryStorage();
    writeKdsEmbedSessionCache(storage, session(now - 1), "staff-1");
    expect(readKdsEmbedSessionCache(storage, now)).toBeNull();
    expect(storage.getItem("restaurant.kds.embed.session.v1")).toBeNull();

    writeKdsEmbedSessionCache(
      storage,
      session(now + KDS_EMBED_CACHE_MIN_REMAINING_MS - 1),
      "staff-1",
    );
    expect(readKdsEmbedSessionCache(storage, now)).toBeNull();

    writeKdsEmbedSessionCache(
      storage,
      session(now + KDS_EMBED_CACHE_MIN_REMAINING_MS + 1),
      "staff-1",
    );
    expect(readKdsEmbedSessionCache(storage, now)).not.toBeNull();
  });

  it("损坏数据、非法字段与存储不可用都安全降级为未命中", () => {
    const storage = new MemoryStorage();
    storage.setItem("restaurant.kds.embed.session.v1", "{not-json");
    expect(readKdsEmbedSessionCache(storage, now)).toBeNull();

    storage.setItem(
      "restaurant.kds.embed.session.v1",
      JSON.stringify({ session: { token: 1 }, subject: "x" }),
    );
    expect(readKdsEmbedSessionCache(storage, now)).toBeNull();

    expect(readKdsEmbedSessionCache(null, now)).toBeNull();
    expect(() => writeKdsEmbedSessionCache(null, session(now + 60_000), null)).not.toThrow();
  });

  it("从 ticket payload 解出员工与门店标识（仅用于本地缓存匹配，不验签）", () => {
    const ticket = makeTicket({ sub: "staff-1", storeId: "store-1", jti: "j1" });
    expect(parseKdsEmbedTicketIdentity(ticket)).toEqual({ subject: "staff-1", storeId: "store-1" });
    expect(parseKdsEmbedTicketIdentity("not-a-jwt")).toBeNull();
    expect(parseKdsEmbedTicketIdentity(makeTicket({ sub: "staff-1" }))).toBeNull();
  });

  it("入口页接线：无票先恢复缓存、成功写入缓存、内嵌会话失效通知宿主", () => {
    const entry = readFileSync(
      resolve(__dirname, "../src/modules/kds/views/KdsEmbedEntryView.vue"),
      "utf8",
    );
    expect(entry).toContain("readKdsEmbedSessionCache(storage)");
    expect(entry).toContain("writeKdsEmbedSessionCache(storage, result, identity?.subject ?? null)");
    expect(entry).toContain('@embed-invalid="handleEmbedInvalid"');
    expect(entry).toContain("notifyNative({ type: \"kds-embed-error\", message: errorMessage.value })");
    // 刷新恢复时不重新发起换票（无票分支 return）
    expect(entry).toContain("if (restored)");
  });
});