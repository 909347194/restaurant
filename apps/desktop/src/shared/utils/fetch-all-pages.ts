/**
 * 分页拉全量：首页拿到 total 后并发补齐剩余页。
 *
 * 用途：点单商品、库存导出这类「必须看到完整集合」的只读场景——
 * 只取第一页会让 pageSize 上限（100）之后的商品在页面上彻底消失，搜索也只覆盖已加载的部分。
 *
 * 保护：
 * - 有限并发（默认每批 3 页），兼顾速度与接口压力；
 * - 上限保护（默认 1000 条），无筛选的超大集合直接失败，让调用方提示缩小范围，
 *   而不是静默拉几百页拖垮接口。
 */
import type { PageData } from "@restaurant/shared";

export interface FetchAllPagesOptions {
  pageSize?: number;
  maxItems?: number;
  concurrency?: number;
}

export async function fetchAllPages<T>(
  fetchPage: (page: number, pageSize: number) => Promise<PageData<T>>,
  options: FetchAllPagesOptions = {},
): Promise<T[]> {
  const pageSize = options.pageSize ?? 100;
  const maxItems = options.maxItems ?? 1000;
  const concurrency = Math.max(1, options.concurrency ?? 3);

  const first = await fetchPage(1, pageSize);
  const pages = Math.ceil(first.total / pageSize);
  if (pages > Math.ceil(maxItems / pageSize)) {
    throw new Error(`共 ${first.total} 条，超出单次加载上限 ${maxItems} 条，请缩小筛选范围`);
  }
  if (pages <= 1) return first.list;

  const all = [...first.list];
  for (let page = 2; page <= pages; page += concurrency) {
    const batch = Array.from(
      { length: Math.min(concurrency, pages - page + 1) },
      (_, i) => fetchPage(page + i, pageSize),
    );
    const chunks = await Promise.all(batch);
    for (const chunk of chunks) all.push(...chunk.list);
  }
  return all;
}
