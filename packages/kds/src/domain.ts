/**
 * KDS 展示域纯函数已下沉到 @restaurant/shared（logic/kds.ts）：
 * 管理端、桌面第二屏与员工 App 共用同一份，本文件仅保留兼容导出，包内外引用路径不变。
 */
export {
  waitMinutes,
  KDS_WAIT_CAP_MINUTES,
  formatWaitMinutes,
  ticketTone,
  KDS_WAIT_WARN_MINUTES,
  KDS_WAIT_LATE_MINUTES,
  waitLevel,
  isLiveItem,
  isPendingItem,
  KDS_SERVICE_STATES,
  KDS_SERVICE_STATE_LABELS,
  describeItemSpec,
  formatItemQuantity,
  groupTicketsByTable,
  orderGroups,
  nextRotationIndex,
  KDS_SCROLL_DEFAULT_SPEED,
  KDS_REMARK_SCROLL_SPEED,
  KDS_SCROLL_START_DELAY_MS,
  KDS_SCROLL_BOTTOM_PAUSE_MS,
  KDS_ROTATION_SAFETY_MS,
  KDS_ROTATION_MAX_DWELL_MS,
  KDS_SCROLL_MAX_SPEED,
  planKdsRotation,
  locateAfterRefresh,
  eventMatchesStore,
  mapKdsEvent,
} from "@restaurant/shared";
export type {
  KdsTone,
  KdsWaitLevel,
  KdsDishLine,
  KdsRemarkLine,
  KdsServiceState,
  KdsTableGroup,
  KdsRotationPlanInput,
  KdsRotationPlan,
  KdsRealtimeScope,
} from "@restaurant/shared";
