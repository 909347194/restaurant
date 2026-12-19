import { describe, expect, it } from "vitest";
import type { PageData } from "@restaurant/shared";
import { fetchAllPages } from "../src/shared/utils/fetch-all-pages";

function paged(total: number, pageSize: number) {
  return (page: number, size: number): Promise<PageData<number>> => {
    expect(size).toBe(pageSize);
    const start = (page - 1) * size;
    return Promise.resolve({
      list: Array.from({ length: Math.max(0, Math.min(size, total - start)) }, (_, i) => start + i),
      total,
    });
  };
}

describe("fetchAllPages", () => {
  it("单页直接返回，不多发请求", async () => {
    let calls = 0;
    const fetcher = (page: number, size: number) => {
      calls += 1;
      return paged(80, 100)(page, size);
    };
    expect(await fetchAllPages(fetcher, { pageSize: 100 })).toHaveLength(80);
    expect(calls).toBe(1);
  });

  it("多页按序拉全量，覆盖 pageSize 之后的商品（回归：只取首页漏商品）", async () => {
    const all = await fetchAllPages(paged(250, 100), { pageSize: 100, concurrency: 3 });
    expect(all).toHaveLength(250);
    expect(all[0]).toBe(0);
    expect(all[100]).toBe(100);
    expect(all[249]).toBe(249);
  });

  it("超出上限时抛错，让调用方提示而不是静默拉几百页", async () => {
    await expect(fetchAllPages(paged(5000, 100), { pageSize: 100, maxItems: 1000 })).rejects.toThrow(/超出单次加载上限/);
  });

  it("某页失败时整批 reject（交给 query 错误态重试）", async () => {
    const fetcher = (page: number, size: number) =>
      page === 3 ? Promise.reject(new Error("boom")) : paged(250, 100)(page, size);
    await expect(fetchAllPages(fetcher, { pageSize: 100, concurrency: 3 })).rejects.toThrow("boom");
  });
});
