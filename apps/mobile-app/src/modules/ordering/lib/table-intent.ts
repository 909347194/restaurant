/**
 * 门店现场 → 代客点单的临时意图（点击空闲桌「去点单」时写入，点单页获得焦点时消费一次）。
 *
 * 不用路由 query 参数传 tableId：点单既是 Tab 又是栈页，参数会留在路由状态里，
 * 下次从底栏正常进入点单时可能又把旧桌预选出来。这里只保留一次性的跨页意图，
 * 消费即清空，不依赖页面是否重新挂载。
 */
let pendingTableId: string | null = null;

/** 记录「进入点单后预选这张桌」 */
export function requestOrderingForTable(tableId: string): void {
  pendingTableId = tableId;
}

/** 只读查看（用于页面首次挂载时初始化，不清空；真正清空交给 consume） */
export function peekOrderingTableIntent(): string | null {
  return pendingTableId;
}

/** 点单页获得焦点时消费一次；无论是否有效都清空，避免残留到下一次进入 */
export function consumeOrderingTableIntent(): string | null {
  const tableId = pendingTableId;
  pendingTableId = null;
  return tableId;
}

/** 退出登录 / 清理时主动丢弃未消费意图 */
export function clearOrderingTableIntent(): void {
  pendingTableId = null;
}
