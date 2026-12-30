<script setup lang="ts">
/**
 * KDS 工单看板（共享展示组件）· C 版布局（2026-12-24 定稿）：
 *
 * - 左宽右窄：左侧只展示一桌——桌号、右上角"已等 X 分"（中性灰，仅提示，不催单）、
 *   菜行不隐藏：员工 App 标记已上的菜保留原位并置灰划线（不误导后厨还能做，也能看到进度）；
 *   整桌全部上齐后整桌从大屏消失，加菜新单生成后重新上屏；
 *   单菜备注内联跟在菜名后；卡底只放整单备注；加菜另起一行追加在末尾并带「加」标记（不合并累加）；
 *   内容超出一屏时，左（菜品/整单备注）右（桌台队列）两侧都会自动缓慢上下滚动（悬停暂停），
 *   后厨电视无人操作也能看全；右侧高亮跟着主卡走。
 * - 轮换：按门店配置的间隔（默认 5 秒）逐桌轮换；大屏上**不显示**秒数、倒计时或进度条——
 *   节奏是后台配置（收银台「后厨第二屏」），不是给后厨看的信息。配置关闭自动轮换时，
 *   固定当前桌，点右侧桌台切换（只切展示，不写任何数据）。
 * - 纯展示：不提供任何写操作、不 emit 任何事件；上齐/划单/退菜由其他端写入。
 */
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import {
  DEFAULT_KDS_CONFIG,
  type KdsConfig,
  type KdsTicket,
} from "@restaurant/shared";
import {
  KDS_REMARK_SCROLL_SPEED,
  KDS_SCROLL_BOTTOM_PAUSE_MS,
  KDS_SCROLL_DEFAULT_SPEED,
  KDS_SCROLL_START_DELAY_MS,
  KDS_SERVICE_STATE_LABELS,
  formatWaitMinutes,
  groupTicketsByTable,
  type KdsServiceState,
  locateAfterRefresh,
  nextRotationIndex,
  orderGroups,
  planKdsRotation,
} from "../domain.js";

const props = withDefaults(
  defineProps<{
    tickets: readonly KdsTicket[];
    /** 门店级大屏展示配置（自动轮换 / 停留秒数 / 轮换顺序 / 是否显示等待时长） */
    config?: Partial<KdsConfig>;
    storeName?: string;
    connected?: boolean;
    emptyText?: string;
  }>(),
  { storeName: "", connected: false, emptyText: "暂无待上 · 顾客下单会立刻出现在这里" },
);

const cfg = computed<KdsConfig>(() => ({ ...DEFAULT_KDS_CONFIG, ...(props.config ?? {}) }));

/** 等待时长只显示到分钟：每 15 秒刷新一次即可（不跑秒） */
const now = ref(Date.now());
const clockTimer = setInterval(() => {
  now.value = Date.now();
}, 15_000);
onUnmounted(() => clearInterval(clockTimer));

/** 顶部只留一个北京时间时钟（后厨对时用），不显示标题/桌数/在线态 */
const beijingTime = ref("");
const beijingFormatter = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const tickBeijing = () => {
  beijingTime.value = beijingFormatter.format(new Date());
};
tickBeijing();
const beijingClock = setInterval(tickBeijing, 1_000);
onUnmounted(() => clearInterval(beijingClock));

/** 左侧主卡当前展示的桌组键；null 表示尚未选中（首次自动选第 1 桌） */
const activeKey = ref<string | null>(null);
/** 最近一次定位到的下标：当前桌出队后，落到它后面那张（越界回到第 1 张） */
const focusIndex = ref(0);

const allGroups = computed(() =>
  orderGroups(groupTicketsByTable(props.tickets, now.value), cfg.value.rotateOrder),
);
/** 可出餐桌只参与主区轮换；等叫桌放右侧队列末尾弱化展示，不占轮换与等待计时 */
const groups = computed(() => allGroups.value.filter((group) => group.serviceState !== "HELD"));
const heldGroups = computed(() => allGroups.value.filter((group) => group.serviceState === "HELD"));
const emptyDisplayText = computed(() =>
  heldGroups.value.length > 0
    ? `暂无待出 · ${heldGroups.value.length} 桌等叫（点下方桌台查看菜品）`
    : props.emptyText,
);
const stateChipClass = (state: KdsServiceState): string => {
  if (state === "SERVING") return "border-emerald-500/35 bg-emerald-500/10 text-emerald-300";
  if (state === "HELD") return "border-sky-500/35 bg-sky-500/10 text-sky-300";
  return "border-amber-500/35 bg-amber-500/10 text-amber-300";
};

/** 正在主区查看的等叫桌；等叫桌不参与自动轮换，但员工可点开查看全部菜品 */
const viewingHeldKey = ref<string | null>(null);
const viewingHeldGroup = computed(
  () => heldGroups.value.find((group) => group.key === viewingHeldKey.value) ?? null,
);
const viewingHeld = computed(() => viewingHeldGroup.value !== null);

const activeIndex = computed(() => {
  const list = groups.value;
  if (!list.length) return 0;
  const located = locateAfterRefresh(
    list.map((g) => g.key),
    activeKey.value,
    focusIndex.value,
  );
  return located;
});

const activeGroup = computed(
  () => viewingHeldGroup.value ?? groups.value[activeIndex.value] ?? null,
);

/** 数据刷新后把高亮钉在当前桌：还在就留原位，出队了就顺延到下一张 */
watch(
  groups,
  (list) => {
    const keys = list.map((g) => g.key);
    const next = locateAfterRefresh(keys, activeKey.value, focusIndex.value);
    focusIndex.value = next;
    activeKey.value = keys[next] ?? null;
  },
  { immediate: true },
);

/** 右侧队列：未上菜名预览（最多两个 + 等） */
const pendingPreview = (group: (typeof allGroups.value)[number]): string => {
  const pending = group.dishes.filter(
    (d) => !d.served && (group.serviceState === "HELD" || !d.held),
  );
  return (
    pending
      .slice(0, 2)
      .map((d) => `${d.goodsName} ${d.quantityText}`)
      .join("、") + (pending.length > 2 ? " 等" : "")
  );
};

/** 菜品行字号：桌面大屏 44px 上限并受视口高度约束；竖屏手机按屏宽收敛，避免一屏只能看几道菜 */
const dishListStyle = { fontSize: "var(--kds-dish-size)" };

/**
 * 自动缓慢滚动（后厨电视无人操作，左右两侧内容超出一屏就自动看全）：
 * - 每帧按速度推进 scrollTop，到底/到顶停一会儿再折返，来回巡游；
 * - 内容放得下时不动；鼠标悬停暂停（桌面端仍可点选）；滚动条隐藏；
 * - 每次换桌/换内容先从顶部停一小会儿再开始走。
 */
function useAutoScroll(
  target: { value: HTMLElement | null },
  opts: { speed?: number; pause?: number; startDelay?: number } = {},
): { reset: (delay?: number) => void; setSpeed: (next: number) => void } {
  let speed = opts.speed ?? KDS_SCROLL_DEFAULT_SPEED;
  const pause = opts.pause ?? KDS_SCROLL_BOTTOM_PAUSE_MS;
  const startDelay = opts.startDelay ?? KDS_SCROLL_START_DELAY_MS;
  let raf = 0;
  let lastTs = 0;
  let direction: 1 | -1 = 1;
  let waitUntil = 0;
  let hovering = false;
  let resumeTimer: ReturnType<typeof setTimeout> | null = null;
  let detach: (() => void) | null = null;
  /**
   * 浮点滚动位置要在 JS 里自己累计：多数屏幕 DPR=1 时 scrollTop 赋值按整像素取整，
   * 每帧 +0.4px 的小步长会被吃掉、永远挪不动；累计到超过 1px 再写回去就正常了。
   */
  let pos = 0;

  const reset = (delay = startDelay) => {
    direction = 1;
    pos = 0;
    waitUntil = performance.now() + delay;
  };

  const setSpeed = (next: number) => {
    if (Number.isFinite(next) && next > 0) speed = next;
  };

  const tick = (ts: number) => {
    raf = requestAnimationFrame(tick);
    const el = target.value;
    const dt = Math.min(0.1, Math.max(0, (ts - lastTs) / 1000));
    lastTs = ts;
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    if (max <= 1) {
      if (el.scrollTop !== 0) el.scrollTop = 0;
      direction = 1;
      pos = 0;
      return;
    }
    // 外部改了滚动位置（点右侧桌台触发的 scrollIntoView、用户拖拽）→ 以真实位置为准继续
    if (Math.abs(el.scrollTop - pos) > 1.5) pos = el.scrollTop;
    if (hovering || ts < waitUntil) return;
    pos += direction * speed * dt;
    if (pos >= max) {
      pos = max;
      direction = -1;
      waitUntil = ts + pause;
    } else if (pos <= 0) {
      pos = 0;
      direction = 1;
      waitUntil = ts + pause;
    }
    el.scrollTop = pos;
  };

  watch(
    () => target.value,
    (el) => {
      detach?.();
      detach = null;
      hovering = false;
      if (!el) return;
      const enter = () => { hovering = true; };
      const leave = () => { hovering = false; };
      const touchStart = () => {
        if (resumeTimer !== null) {
          clearTimeout(resumeTimer);
          resumeTimer = null;
        }
        hovering = true;
      };
      // 触屏抬手后保留一段静置时间，避免与惯性滚动/阅读争抢同时立刻恢复自动滚动
      const touchEnd = () => {
        if (resumeTimer !== null) clearTimeout(resumeTimer);
        resumeTimer = setTimeout(() => {
          resumeTimer = null;
          hovering = false;
        }, 2_500);
      };
      el.addEventListener("pointerenter", enter);
      el.addEventListener("pointerleave", leave);
      el.addEventListener("touchstart", touchStart, { passive: true });
      el.addEventListener("touchend", touchEnd, { passive: true });
      el.addEventListener("touchcancel", touchEnd, { passive: true });
      detach = () => {
        if (resumeTimer !== null) {
          clearTimeout(resumeTimer);
          resumeTimer = null;
        }
        el.removeEventListener("pointerenter", enter);
        el.removeEventListener("pointerleave", leave);
        el.removeEventListener("touchstart", touchStart);
        el.removeEventListener("touchend", touchEnd);
        el.removeEventListener("touchcancel", touchEnd);
      };
      reset(startDelay);
    },
    { immediate: true },
  );

  raf = requestAnimationFrame(tick);
  onUnmounted(() => {
    cancelAnimationFrame(raf);
    detach?.();
  });
  return { reset, setSpeed };
}

const dishListRef = ref<HTMLElement | null>(null);
const remarksRef = ref<HTMLElement | null>(null);
const dishScroll = useAutoScroll(dishListRef, { speed: KDS_SCROLL_DEFAULT_SPEED });
const remarksScroll = useAutoScroll(remarksRef, { speed: KDS_REMARK_SCROLL_SPEED });

/** 右侧队列：当前桌滚出可视区时自动跟到可见位置（桌多时不会高亮到屏外） */
const queueList = ref<HTMLElement | null>(null);
useAutoScroll(queueList, { speed: 16, startDelay: 800 });
watch(
  [activeIndex, () => groups.value.length, viewingHeldKey],
  () => {
    void nextTick(() => {
      const selector = viewingHeldKey.value
        ? '[data-held-active="true"]'
        : '[data-active="true"]';
      queueList.value
        ?.querySelector<HTMLElement>(selector)
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  },
  { immediate: true },
);

// ---------- 内容感知轮换：左侧内容滚到底再切桌 ----------
let rotateTimer: ReturnType<typeof setTimeout> | null = null;
let touchHoldTimer: ReturnType<typeof setTimeout> | null = null;
let currentDwellMs = Math.max(0, cfg.value.rotateSeconds) * 1000;
let disposed = false;

/** 触屏浏览时暂停自动切桌，抬手一段时间后再恢复轮换，避免员工刚滑到一半就被换走 */
function handleBoardTouchStart(): void {
  stopRotate();
  if (touchHoldTimer !== null) clearTimeout(touchHoldTimer);
  touchHoldTimer = setTimeout(() => {
    touchHoldTimer = null;
    if (!disposed) scheduleRotate(currentDwellMs);
  }, 12_000);
}

function stopRotate(): void {
  if (rotateTimer !== null) {
    clearTimeout(rotateTimer);
    rotateTimer = null;
  }
}

function scheduleRotate(delayMs: number = currentDwellMs): void {
  stopRotate();
  // 正在查看等叫桌时暂停自动轮换，避免员工刚点开就被切走
  if (disposed || viewingHeldKey.value || !cfg.value.autoRotate || groups.value.length <= 1) return;
  rotateTimer = setTimeout(() => {
    rotateTimer = null;
    if (disposed) return;
    const total = groups.value.length;
    if (!cfg.value.autoRotate || total <= 1) return;
    const next = nextRotationIndex(activeIndex.value, total);
    focusIndex.value = next;
    activeKey.value = groups.value[next]?.key ?? null;
  }, Math.max(0, delayMs));
}

/**
 * 左侧菜品区与整单备注区各自可能超出一屏；两者都要至少滚到底并留出尾行阅读时间。
 * 内容放得下时不额外延长；极端长单只给当前桌在可读速度上限内自适应提速。
 */
function refreshRotationPlan(resetScroll = true): void {
  void nextTick(() => {
    if (disposed) return;
    const baseDwellMs = Math.max(0, cfg.value.rotateSeconds) * 1000;
    const dishEl = dishListRef.value;
    const remarkEl = remarksRef.value;
    const dishDistance = dishEl ? Math.max(0, dishEl.scrollHeight - dishEl.clientHeight) : 0;
    const remarkDistance = remarkEl ? Math.max(0, remarkEl.scrollHeight - remarkEl.clientHeight) : 0;
    const dishPlan = planKdsRotation({
      scrollDistance: dishDistance,
      baseDwellMs,
      normalSpeedPxPerSec: KDS_SCROLL_DEFAULT_SPEED,
    });
    const remarkPlan = planKdsRotation({
      scrollDistance: remarkDistance,
      baseDwellMs,
      normalSpeedPxPerSec: KDS_REMARK_SCROLL_SPEED,
    });
    currentDwellMs = Math.max(dishPlan.dwellMs, remarkPlan.dwellMs);
    dishScroll.setSpeed(dishPlan.speedPxPerSec);
    remarksScroll.setSpeed(remarkPlan.speedPxPerSec);
    if (resetScroll) {
      dishScroll.reset(KDS_SCROLL_START_DELAY_MS);
      remarksScroll.reset(KDS_SCROLL_START_DELAY_MS);
    }
    scheduleRotate(currentDwellMs);
  });
}

/** 当前桌的菜品/整单备注发生变化（切桌、加菜、退菜）才重新量高；15 秒时钟刷新不重置滚动 */
const activeContentSignature = computed(() => {
  const group = activeGroup.value;
  if (!group) return "";
  return [
    group.dishes
      .map(
        (dish) =>
          `${dish.key}:${dish.goodsName}:${dish.spec}:${dish.quantityText}:${dish.remark ?? ""}`,
      )
      .join("\u0001"),
    group.remarks.map((remark) => `${remark.key}:${remark.text}`).join("\u0002"),
  ].join("\u0003");
});

watch(
  [() => activeGroup.value?.key ?? null, activeContentSignature],
  () => refreshRotationPlan(true),
  { immediate: true, flush: "post" },
);

// 间隔秒数或开关变化（含保存配置后的实时推送）→ 按新节奏重新排计时
watch(
  () => [cfg.value.autoRotate, cfg.value.rotateSeconds] as const,
  () => refreshRotationPlan(false),
  { immediate: true, flush: "post" },
);

/** 等叫桌从队列消失（被叫起进入正常队列 / 上齐 / 撤单）时退出等叫查看；被叫起则直接接着看这桌 */
watch(
  heldGroups,
  (list) => {
    const key = viewingHeldKey.value;
    if (!key || list.some((group) => group.key === key)) return;
    viewingHeldKey.value = null;
    const idx = groups.value.findIndex((group) => group.key === key);
    if (idx >= 0) {
      focusIndex.value = idx;
      activeKey.value = key;
    }
    refreshRotationPlan(true);
  },
  { immediate: false },
);

// 队列从 1 桌变为多桌时补上计时；从多桌变回 1 桌时停止轮换
watch(
  () => groups.value.length,
  (total) => {
    if (total <= 1) {
      stopRotate();
    } else if (rotateTimer === null) {
      scheduleRotate(currentDwellMs);
    }
  },
);

onUnmounted(() => {
  disposed = true;
  stopRotate();
  if (touchHoldTimer !== null) {
    clearTimeout(touchHoldTimer);
    touchHoldTimer = null;
  }
});

/** 点右侧桌台：切到该桌（只切展示，不写数据），并重新计时 */
function focusGroup(index: number, key: string): void {
  const wasViewingHeld = viewingHeldKey.value !== null;
  viewingHeldKey.value = null;
  const same = activeKey.value === key;
  focusIndex.value = index;
  activeKey.value = key;
  if (same && !wasViewingHeld) scheduleRotate(currentDwellMs);
}

/** 点等叫桌：在主区查看该桌全部菜品；再点一次收起并恢复轮换 */
function focusHeldGroup(key: string): void {
  if (viewingHeldKey.value === key) {
    viewingHeldKey.value = null;
    refreshRotationPlan(true);
    return;
  }
  viewingHeldKey.value = key;
  stopRotate();
}

/** 外带组标题过长（"外带 0008"），拆成主标题 + 副号 */
const labelParts = (label: string): { main: string; sub: string } => {
  const m = label.match(/^外带\s+(\S+)$/);
  return m ? { main: "外带", sub: m[1]! } : { main: label, sub: "" };
};
</script>

<template>
  <div
    class="flex h-full min-h-0 w-full flex-1 flex-col bg-[#09090b] text-zinc-100 tabular-nums"
    @touchstart.passive="handleBoardTouchStart"
  >
    <!-- 顶部只保留一个北京时间时钟，其余空间全部让给菜品 -->
    <div class="flex h-[46px] shrink-0 items-center justify-end border-b border-zinc-800 px-7 max-lg:h-[38px] max-lg:px-4">
      <span class="text-[19px] font-medium tracking-wide text-zinc-400 tabular-nums max-lg:text-[13px]">北京时间 {{ beijingTime }}</span>
    </div>

    <div class="flex min-h-0 flex-1 gap-5 px-8 py-5 max-lg:flex-col max-lg:gap-2 max-lg:px-3 max-lg:py-2.5">
      <!-- ============ 左宽：当前一桌的全部菜 ============ -->
      <main class="relative flex min-h-0 min-w-0 flex-1 overflow-hidden max-lg:w-full max-lg:flex-col">
        <div
          v-if="!activeGroup"
          class="flex flex-1 items-center justify-center rounded-[20px] border border-zinc-800 bg-gradient-to-b from-zinc-900 to-[#121214]"
        >
          <p class="text-xl text-zinc-600 max-lg:text-base">{{ emptyDisplayText }}</p>
        </div>

        <article
          v-else
          :key="activeGroup.key"
          class="flex min-h-0 w-full flex-1 flex-col overflow-hidden rounded-[20px] border bg-gradient-to-b max-lg:rounded-2xl"
          :class="viewingHeld
            ? 'border-sky-500/50 from-[#0c1a22] to-[#101216]'
            : 'border-zinc-700 from-[#1a1a1d] to-[#121214]'"
        >
          <!-- 桌头：紧凑一行（桌号 + 结账态），时间仍只在右上角一行中性灰小字 -->
          <div class="flex shrink-0 items-center justify-between gap-6 border-b border-zinc-800 px-[30px] pb-3 pt-3.5 max-lg:gap-2 max-lg:px-4 max-lg:pb-2 max-lg:pt-2.5">
            <div class="flex min-w-0 items-center gap-4 max-lg:gap-2">
              <div class="shrink-0 text-[64px] font-black leading-[0.88] tracking-tight max-lg:text-[40px]">
                {{ labelParts(activeGroup.label).main
                }}<span
                  v-if="labelParts(activeGroup.label).sub"
                  class="ml-2.5 text-[30px] font-bold text-zinc-400 max-lg:ml-1.5 max-lg:text-[19px]"
                >{{ labelParts(activeGroup.label).sub }}</span>
              </div>
              <span
                class="shrink-0 rounded-md border px-2.5 py-0.5 text-[13px] font-semibold max-lg:px-1.5 max-lg:text-[11px]"
                :class="activeGroup.hasUnpaid
                  ? 'border-amber-500/45 text-amber-400'
                  : 'border-zinc-700 text-zinc-400'"
              >{{ activeGroup.hasUnpaid ? "未结账" : "已结账" }}</span>
              <span
                v-if="viewingHeld"
                class="shrink-0 rounded-md border border-sky-500/45 bg-sky-500/10 px-2.5 py-0.5 text-[13px] font-semibold text-sky-300 max-lg:px-1.5 max-lg:text-[11px]"
              >等叫</span>
            </div>
            <div
              v-if="cfg.showWaitTime && !viewingHeld"
              class="flex shrink-0 items-center gap-2 text-[19px] font-medium text-zinc-500 max-lg:gap-1 max-lg:text-[13px]"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" class="size-5 opacity-75 max-lg:size-4">
                <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.2 1.9" />
              </svg>
              <span>已等 {{ formatWaitMinutes(activeGroup.waitMinutes) }}</span>
            </div>
          </div>

          <!-- 整桌全部菜品：一道不折叠，按点单顺序；单菜备注内联跟在菜名后；加菜追加在后带「加」标记 -->
          <div
            ref="dishListRef"
            class="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-[30px] py-1 [--kds-dish-size:min(44px,4.2vh)] [scrollbar-width:none] [touch-action:pan-y] [-webkit-overflow-scrolling:touch] [&::-webkit-scrollbar]:hidden max-lg:px-4 max-lg:py-0.5 max-lg:[--kds-dish-size:clamp(22px,7.2vw,34px)]"
            :style="dishListStyle"
          >
            <div
              v-for="dish in activeGroup.dishes"
              :key="dish.key"
              class="flex min-h-[1.5em] flex-1 shrink-0 items-center justify-between gap-5 border-b border-zinc-800/70 last:border-b-0 max-lg:gap-3"
              :class="dish.served ? 'opacity-40' : dish.held ? (viewingHeld ? 'opacity-90' : 'opacity-55') : ''"
            >
              <div class="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span
                  class="shrink-0 whitespace-nowrap font-extrabold leading-tight"
                  :class="dish.served ? 'text-zinc-500 line-through decoration-2 decoration-zinc-500' : dish.held ? (viewingHeld ? 'text-sky-100' : 'text-zinc-400') : ''"
                >{{ dish.goodsName }}</span>
                <span v-if="dish.spec" class="shrink-0 whitespace-nowrap text-[0.4em] text-zinc-400">{{ dish.spec }}</span>
                <span
                  v-if="dish.remark"
                  class="min-w-0 whitespace-normal break-words rounded-md border border-amber-500/30 bg-amber-500/[0.12] px-[0.5em] py-[0.08em] text-[0.48em] font-bold leading-snug text-amber-300"
                >{{ dish.remark }}</span>
              </div>
              <div class="flex shrink-0 items-center gap-[0.3em]">
                <span
                  v-if="dish.held"
                  class="inline-flex h-[0.92em] shrink-0 items-center justify-center rounded-lg border border-sky-500/40 bg-sky-500/10 px-[0.28em] font-extrabold leading-none text-sky-300"
                ><span class="text-[0.4em]">等叫</span></span>
                <span
                  v-if="dish.added"
                  class="inline-flex h-[0.92em] w-[0.92em] shrink-0 items-center justify-center rounded-lg border border-amber-500/40 bg-amber-500/15 font-extrabold leading-none text-amber-400"
                ><span class="text-[0.44em]">加</span></span>
                <span
                  class="whitespace-nowrap font-extrabold"
                  :class="dish.served ? 'text-zinc-500' : dish.held ? 'text-zinc-400' : 'text-amber-400'"
                >{{ dish.quantityText }}</span>
              </div>
            </div>
          </div>

          <!-- 整单备注：只有整单备注才贴卡底；单菜备注已内联在菜品行里；单子很多时限高滚动不挤占菜品 -->
          <div
            v-if="activeGroup.remarks.length"
            ref="remarksRef"
            class="mx-[30px] mb-3 max-h-[170px] shrink-0 overflow-y-auto overscroll-contain rounded-[9px] border-l-4 border-amber-500/65 bg-amber-500/[0.065] px-4 py-2.5 [scrollbar-width:none] [touch-action:pan-y] [-webkit-overflow-scrolling:touch] [&::-webkit-scrollbar]:hidden max-lg:mx-4 max-lg:mb-2 max-lg:max-h-[96px] max-lg:px-3 max-lg:py-1.5"
          >
            <div
              v-for="r in activeGroup.remarks"
              :key="r.key"
              class="flex gap-3 text-[19px] leading-relaxed max-lg:gap-2 max-lg:text-[13px] max-lg:leading-snug"
            >
              <span class="min-w-[76px] shrink-0 font-bold text-amber-400 max-lg:min-w-[44px]">整单</span>
              <span class="min-w-0 break-words text-zinc-200">{{ r.text }}</span>
            </div>
          </div>
        </article>
      </main>

      <!-- ============ 右窄：全部待上桌的队列 ============ -->
      <aside class="flex min-h-0 w-[520px] shrink-0 flex-col gap-[11px] max-lg:order-first max-lg:w-full max-lg:gap-1.5">
        <div class="flex shrink-0 items-baseline justify-between px-1 max-lg:hidden">
          <span class="text-[16px] tracking-[0.1em] text-zinc-400">待 上 桌 台</span>
          <span v-if="!cfg.autoRotate && groups.length > 1" class="text-[13px] text-zinc-500">点桌台切换</span>
        </div>

        <div
          ref="queueList"
          class="flex min-h-0 flex-1 flex-col gap-[11px] overflow-y-auto overscroll-contain [scrollbar-width:none] [touch-action:pan-y] [-webkit-overflow-scrolling:touch] [&::-webkit-scrollbar]:hidden max-lg:flex-none max-lg:flex-row max-lg:gap-2 max-lg:overflow-x-auto max-lg:overflow-y-hidden max-lg:[touch-action:pan-x] max-lg:px-0.5 max-lg:py-0.5"
        >
          <div
            v-for="(group, index) in groups"
            :key="group.key"
            :data-active="index === activeIndex && !viewingHeld ? 'true' : 'false'"
            class="relative flex h-[118px] shrink-0 cursor-pointer flex-col justify-center gap-2 overflow-hidden rounded-[14px] border px-[18px] py-3.5 transition-colors max-lg:h-auto max-lg:w-[182px] max-lg:min-w-0 max-lg:max-w-none max-lg:justify-center max-lg:gap-1 max-lg:rounded-xl max-lg:px-3 max-lg:py-2"
            :class="index === activeIndex && !viewingHeld
              ? 'border-amber-500 bg-amber-500/10 shadow-[0_0_0_1px_rgba(245,158,11,0.25)]'
              : 'border-zinc-800 bg-[#131316] hover:border-zinc-700'"
            @click="focusGroup(index, group.key)"
          >
            <span
              v-if="index === activeIndex && !viewingHeld"
              class="absolute inset-y-0 left-0 w-1 bg-amber-500 max-lg:inset-x-0 max-lg:inset-y-auto max-lg:bottom-0 max-lg:h-[3px] max-lg:w-auto"
            />
            <div class="flex items-center justify-between gap-3 max-lg:gap-2">
              <div class="flex min-w-0 items-center gap-2.5 max-lg:gap-1.5">
                <div class="shrink-0 text-[32px] font-extrabold leading-none max-lg:text-[22px]">
                  {{ labelParts(group.label).main
                  }}<span
                    v-if="labelParts(group.label).sub"
                    class="ml-2 text-[17px] font-semibold text-zinc-400 max-lg:ml-1 max-lg:text-[13px]"
                  >{{ labelParts(group.label).sub }}</span>
                </div>
                <span
                  v-if="group.partySize"
                  class="shrink-0 text-[16px] font-medium text-zinc-400 max-lg:text-[12px]"
                >{{ group.partySize }} 人</span>
                <span
                  class="shrink-0 rounded-md border px-2 py-0.5 text-[13px] font-semibold leading-tight max-lg:px-1.5 max-lg:text-[10px]"
                  :class="stateChipClass(group.serviceState)"
                >{{ KDS_SERVICE_STATE_LABELS[group.serviceState] }}</span>
              </div>
              <div
                v-if="cfg.showWaitTime && group.serviceState !== 'HELD'"
                class="shrink-0 text-[18px] font-medium text-zinc-500 max-lg:hidden"
              >
                {{ formatWaitMinutes(group.waitMinutes) }}
              </div>
            </div>
            <div class="truncate text-[16px] text-zinc-400 max-lg:text-[12px] max-lg:leading-4">{{ pendingPreview(group) }}</div>
          </div>

          <!-- 等叫桌：不参与主区自动轮换，但点按可在主区查看全部菜品 -->
          <div
            v-for="group in heldGroups"
            :key="`held:${group.key}`"
            :data-held-active="viewingHeldKey === group.key ? 'true' : 'false'"
            class="relative flex h-[118px] shrink-0 cursor-pointer flex-col justify-center gap-2 overflow-hidden rounded-[14px] border px-[18px] py-3.5 transition-colors max-lg:h-auto max-lg:w-[182px] max-lg:min-w-0 max-lg:justify-center max-lg:gap-1 max-lg:rounded-xl max-lg:px-3 max-lg:py-2"
            :class="viewingHeldKey === group.key
              ? 'border-sky-400 bg-sky-500/10 shadow-[0_0_0_1px_rgba(56,189,248,0.25)]'
              : 'border-zinc-800/70 bg-[#101012] opacity-75 hover:border-zinc-700'"
            @click="focusHeldGroup(group.key)"
          >
            <span
              v-if="viewingHeldKey === group.key"
              class="absolute inset-y-0 left-0 w-1 bg-sky-400 max-lg:inset-x-0 max-lg:inset-y-auto max-lg:bottom-0 max-lg:h-[3px] max-lg:w-auto"
            />
            <div class="flex items-center justify-between gap-3 max-lg:gap-2">
              <div class="flex min-w-0 items-center gap-2.5 max-lg:gap-1.5">
                <div class="shrink-0 text-[32px] font-extrabold leading-none text-zinc-300 max-lg:text-[22px]">
                  {{ labelParts(group.label).main
                  }}<span
                    v-if="labelParts(group.label).sub"
                    class="ml-2 text-[17px] font-semibold text-zinc-500 max-lg:ml-1 max-lg:text-[13px]"
                  >{{ labelParts(group.label).sub }}</span>
                </div>
                <span
                  v-if="group.partySize"
                  class="shrink-0 text-[16px] font-medium text-zinc-500 max-lg:text-[12px]"
                >{{ group.partySize }} 人</span>
                <span
                  class="shrink-0 rounded-md border px-2 py-0.5 text-[13px] font-semibold leading-tight max-lg:px-1.5 max-lg:text-[10px]"
                  :class="stateChipClass(group.serviceState)"
                >{{ KDS_SERVICE_STATE_LABELS[group.serviceState] }}</span>
              </div>
            </div>
            <div class="truncate text-[16px] text-zinc-500 max-lg:text-[12px] max-lg:leading-4">{{ pendingPreview(group) }}</div>
          </div>
        </div>

        <div class="flex shrink-0 items-center justify-between border-t border-zinc-800 px-1 py-2.5 text-[13px] text-zinc-500 max-lg:hidden">
          <div class="flex items-center gap-1.5">
            <span
              v-for="(group, index) in groups"
              :key="group.key"
              class="size-2 rounded-full"
              :class="index === activeIndex ? 'bg-amber-500' : 'bg-zinc-700'"
            />
          </div>
          <span v-if="viewingHeld">
            查看等叫桌 · 不参与轮换<template v-if="groups.length"> · 待出 {{ groups.length }} 桌</template>
          </span>
          <span v-else>
            第 {{ groups.length ? activeIndex + 1 : 0 }} / {{ groups.length }} 桌<template v-if="heldGroups.length"> · 等叫 {{ heldGroups.length }} 桌</template>
          </span>
        </div>
      </aside>
    </div>
  </div>
</template>
