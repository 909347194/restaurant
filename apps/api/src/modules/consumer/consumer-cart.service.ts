/**
 * 同桌共享购物车（服务端唯一事实源）：
 * - 挂在桌会话上，同桌任意游客可加/改/删/清空；
 * - 每次写命令带 opId（幂等），DB 记录 session_cart_ops；重放返回当前购物车不重复累加；
 * - 事务内锁桌会话行与购物车行，写后 version+1 并广播 consumer:cart:updated；
 * - 购物车只存选择（商品/SKU/选项/数量/备注），读取时按当前菜单实时校验在售与算价；
 * - 售罄/下架行保留展示但标记不可用（available=false），提交订单时整体拦截。
 */
import {
  CONSUMER_CART_MAX_QUANTITY,
  ERROR_CODES,
  SOCKET_EVENTS,
  STORE_CONSUMER_SETTINGS_DEFAULTS,
  type ConsumerCart,
  type ConsumerCartAddInput,
  type ConsumerCartItem,
  type ConsumerCartUpdateInput,
} from "@restaurant/shared";
import { and, asc, eq, inArray } from "drizzle-orm";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { emitToConsumerSession } from "../../infra/socket/socket.gateway.js";
import { goodsSkus, optionGroups, options } from "../store/goods-option.table.js";
import { categories, goods, storeGoods } from "../store/store.table.js";
import { requireGuestContext } from "./consumer.auth.js";
import { money } from "./consumer.service.js";
import {
  sessionCartItems,
  sessionCartOps,
  sessionCarts,
  storeConsumerSettings,
  type SessionCartItemRow,
} from "./consumer.table.js";
import { tableSessions } from "../session/table-session.table.js";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function normalizeOptionIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v): v is string => typeof v === "string"))].sort();
}

function lineKey(input: {
  storeGoodsId: string;
  skuId: string | null;
  optionIds: string[];
  remark: string | null;
}): string {
  return `${input.storeGoodsId}|${input.skuId ?? ""}|${input.optionIds.join(",")}|${input.remark ?? ""}`;
}

function normalizeRemark(remark: string | null | undefined): string | null {
  if (remark === undefined || remark === null) return null;
  const trimmed = remark.trim();
  return trimmed ? trimmed : null;
}

/** 写操作前置校验：锁桌会话（行锁），仅用餐中且门店开启扫码点单/未暂停接单可写 */
async function lockWritableSessionTx(tx: DbTx, sessionId: string, storeId: string): Promise<void> {
  const session = await tx
    .select()
    .from(tableSessions)
    .where(eq(tableSessions.id, sessionId))
    .for("update");
  const row = session[0];
  if (!row || row.storeId !== storeId) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "桌台会话不存在或已失效，请重新扫码", 401);
  }
  if (row.status !== "OPEN") {
    throw new BusinessError(
      ERROR_CODES.SESSION_NOT_OPEN,
      row.status === "SETTLED"
        ? "本桌已结账，暂不能修改购物车；如需加菜请联系服务员"
        : "本次用餐已结束，请重新扫码",
      409,
    );
  }
  const [settingsRow] = await tx
    .select()
    .from(storeConsumerSettings)
    .where(eq(storeConsumerSettings.storeId, storeId))
    .limit(1);
  // 代客模式（员工换票兑换来的凭证）：员工已经站在桌边，门店「顾客扫码点单」总开关不该拦他，
  // 但仍尊重「暂停接单」——暂停是经营状态，代客点单同样要停。
  const isStaffEntry = Boolean(getContext().guestStaffId);
  // 未配置的门店按默认值处理（默认总开关关闭、默认未暂停），与 loadStoreConsumerSettings 同一口径
  const orderingEnabled =
    settingsRow?.orderingEnabled ?? STORE_CONSUMER_SETTINGS_DEFAULTS.orderingEnabled;
  const acceptingOrders =
    settingsRow?.acceptingOrders ?? STORE_CONSUMER_SETTINGS_DEFAULTS.acceptingOrders;
  if (!orderingEnabled && !isStaffEntry) {
    throw new BusinessError(
      ERROR_CODES.CONSUMER_ORDERING_DISABLED,
      "本店暂未开放扫码点单，请联系服务员",
      409,
    );
  }
  if (!acceptingOrders) {
    throw new BusinessError(
      ERROR_CODES.CONSUMER_ORDERING_PAUSED,
      "本店暂时停止接单，请稍后再试",
      409,
    );
  }
}

/** 记录命令幂等键；返回 true=首次执行，false=重复命令 */
async function claimOpTx(tx: DbTx, opId: string, sessionId: string): Promise<boolean> {
  const inserted = await tx
    .insert(sessionCartOps)
    .values({ opId, sessionId })
    .onConflictDoNothing()
    .returning({ opId: sessionCartOps.opId });
  return inserted.length > 0;
}

/** 确保购物车头存在并加行锁 */
async function lockCartTx(tx: DbTx, sessionId: string, storeId: string) {
  await tx.insert(sessionCarts).values({ sessionId, storeId, version: 0 }).onConflictDoNothing();
  const [cart] = await tx
    .select()
    .from(sessionCarts)
    .where(eq(sessionCarts.sessionId, sessionId))
    .for("update");
  if (!cart) throw new Error("初始化共享购物车失败");
  return cart;
}

async function bumpCartTx(tx: DbTx, sessionId: string, cart: { version: number }): Promise<void> {
  await tx
    .update(sessionCarts)
    .set({ version: cart.version + 1, updatedAt: new Date() })
    .where(eq(sessionCarts.sessionId, sessionId));
}

/** 事务内加购校验：商品在售、规格/选项规则（与下单核心同口径，提交时核心还会再次全量校验） */
async function assertSelectionAddableTx(
  tx: DbTx,
  storeId: string,
  input: ConsumerCartAddInput,
): Promise<"FIXED" | "WEIGHTED"> {
  const [found] = await tx
    .select({ sg: storeGoods, g: goods, categoryStatus: categories.status })
    .from(storeGoods)
    .innerJoin(goods, eq(goods.id, storeGoods.goodsId))
    .leftJoin(categories, eq(categories.id, goods.categoryId))
    .where(and(eq(storeGoods.id, input.storeGoodsId), eq(storeGoods.storeId, storeId)))
    .limit(1);
  if (
    !found ||
    found.g.status === "DISABLED" ||
    found.sg.status === "OFF_SALE" ||
    (found.g.categoryId && found.categoryStatus !== "ACTIVE")
  ) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "该商品已下架，暂不可加购", 400);
  }
  if (found.sg.status === "SOLD_OUT") {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      `商品「${found.g.name}」今日已售罄，暂不可加购`,
      400,
    );
  }
  if (found.sg.status !== "ON_SALE") {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      `商品「${found.g.name}」当前不可售`,
      400,
    );
  }
  // 称重菜顾客可自助下单：金额不由顾客填，购物车按「单价/单位」展示，待员工称重后录入金额
  const pricingType = found.g.pricingType === "WEIGHTED" ? "WEIGHTED" : "FIXED";

  const enabledSkus = await tx
    .select()
    .from(goodsSkus)
    .where(and(eq(goodsSkus.goodsId, found.g.id), eq(goodsSkus.status, "ENABLED")));
  if (enabledSkus.length > 0) {
    if (!input.skuId) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        `商品「${found.g.name}」须选择规格`,
        400,
      );
    }
    if (!enabledSkus.some((s) => s.id === input.skuId)) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "规格不属于该商品或已停用", 400);
    }
  } else if (input.skuId) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      `商品「${found.g.name}」无规格，不可指定规格`,
      400,
    );
  }

  const optionIds = [...new Set(input.optionIds ?? [])];
  if (optionIds.length !== (input.optionIds ?? []).length) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "同一选项不可重复选择", 400);
  }
  if (optionIds.length > 0) {
    const selected = await tx
      .select({ opt: options, grp: optionGroups })
      .from(options)
      .innerJoin(optionGroups, eq(optionGroups.id, options.groupId))
      .where(and(inArray(options.id, optionIds), eq(options.status, "ENABLED")));
    if (selected.length !== optionIds.length) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "选项不存在或已停用", 400);
    }
    for (const s of selected) {
      if (s.grp.goodsId !== found.g.id) {
        throw new BusinessError(
          ERROR_CODES.VALIDATION_FAILED,
          `选项「${s.opt.name}」不属于该商品`,
          400,
        );
      }
      if (s.grp.status !== "ENABLED") {
        throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, `选项「${s.opt.name}」已停用`, 400);
      }
    }
    const byGroup = new Map<string, number>();
    for (const s of selected) byGroup.set(s.grp.id, (byGroup.get(s.grp.id) ?? 0) + 1);
    const enabledGroups = await tx
      .select()
      .from(optionGroups)
      .where(and(eq(optionGroups.goodsId, found.g.id), eq(optionGroups.status, "ENABLED")));
    for (const grp of enabledGroups) {
      const count = byGroup.get(grp.id) ?? 0;
      if (grp.selectMode === "SINGLE" && count > 1) {
        throw new BusinessError(
          ERROR_CODES.VALIDATION_FAILED,
          `选项组「${grp.name}」为单选，最多选一项`,
          400,
        );
      }
      if (grp.required && count === 0) {
        throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, `选项组「${grp.name}」为必选`, 400);
      }
    }
  } else {
    const requiredGroups = await tx
      .select()
      .from(optionGroups)
      .where(
        and(
          eq(optionGroups.goodsId, found.g.id),
          eq(optionGroups.status, "ENABLED"),
          eq(optionGroups.required, true),
        ),
      );
    if (requiredGroups.length > 0) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        `选项组「${requiredGroups[0]!.name}」为必选`,
        400,
      );
    }
  }
  return pricingType;
}

/**
 * 购物车实时算价与可售校验（只在事务外调用）：
 * 商品缺失/下架/沽清、规格或选项变更都会标为不可用，但保留行让顾客看到并移除。
 */
export async function priceCartRows(
  storeId: string,
  rows: SessionCartItemRow[],
  viewerGuestId?: string,
): Promise<ConsumerCartItem[]> {
  if (rows.length === 0) return [];
  const storeGoodsIds = [...new Set(rows.map((r) => r.storeGoodsId))];
  const sgRows = await db
    .select({ sg: storeGoods, g: goods, categoryStatus: categories.status })
    .from(storeGoods)
    .innerJoin(goods, eq(goods.id, storeGoods.goodsId))
    .leftJoin(categories, eq(categories.id, goods.categoryId))
    .where(and(eq(storeGoods.storeId, storeId), inArray(storeGoods.id, storeGoodsIds)));
  const sgById = new Map(sgRows.map((r) => [r.sg.id, r]));

  const goodsIds = [...new Set(sgRows.map((r) => r.g.id))];
  const [skuRows, groupRows, optionJoins] = goodsIds.length
    ? await Promise.all([
        db
          .select()
          .from(goodsSkus)
          .where(and(inArray(goodsSkus.goodsId, goodsIds), eq(goodsSkus.status, "ENABLED"))),
        db
          .select()
          .from(optionGroups)
          .where(and(inArray(optionGroups.goodsId, goodsIds), eq(optionGroups.status, "ENABLED")))
          .orderBy(asc(optionGroups.sortOrder)),
        db
          .select({ opt: options, grp: optionGroups })
          .from(options)
          .innerJoin(optionGroups, eq(optionGroups.id, options.groupId))
          .where(
            and(
              inArray(optionGroups.goodsId, goodsIds),
              eq(optionGroups.status, "ENABLED"),
              eq(options.status, "ENABLED"),
            ),
          ),
      ])
    : [[], [], []];

  const skusByGoods = new Map<string, typeof skuRows>();
  for (const sku of skuRows) {
    const list = skusByGoods.get(sku.goodsId) ?? [];
    list.push(sku);
    skusByGoods.set(sku.goodsId, list);
  }
  const groupsByGoods = new Map<string, typeof groupRows>();
  for (const grp of groupRows) {
    const list = groupsByGoods.get(grp.goodsId) ?? [];
    list.push(grp);
    groupsByGoods.set(grp.goodsId, list);
  }
  const optionById = new Map(optionJoins.map((j) => [j.opt.id, j]));

  return rows.map((row) => {
    const optionIds = normalizeOptionIds(row.optionIds);
    const found = sgById.get(row.storeGoodsId);
    const base = {
      id: row.id,
      storeGoodsId: row.storeGoodsId,
      goodsId: found?.g.id ?? null,
      goodsName: found?.g.name ?? "已下架商品",
      pricingType: (found?.g.pricingType === "WEIGHTED" ? "WEIGHTED" : "FIXED") as
        | "FIXED"
        | "WEIGHTED",
      unit: found?.g.unit ?? "份",
      skuId: row.skuId,
      skuName: null as string | null,
      optionIds,
      optionNames: [] as string[],
      quantity: row.quantity,
      remark: row.remark,
      unitPrice: 0,
      lineAmount: 0,
      available: false,
      unavailableReason: null as string | null,
      // 行添加人归属：合并过多人的行 createdByGuest 置空，避免误标为某一人添加；
      // 内部读取未提供 viewerGuestId 时返回 null，不能误判为「同桌添加」
      addedBySelf: viewerGuestId && row.createdByGuest ? row.createdByGuest === viewerGuestId : null,
    };
    if (
      !found ||
      found.g.status === "DISABLED" ||
      found.sg.status === "OFF_SALE" ||
      (found.g.categoryId && found.categoryStatus !== "ACTIVE")
    ) {
      return { ...base, unavailableReason: "商品已下架，请移除" };
    }
    if (found.sg.status === "SOLD_OUT") {
      return { ...base, unitPrice: Number(found.sg.price), unavailableReason: "已售罄，请移除" };
    }
    if (found.sg.status !== "ON_SALE") {
      return { ...base, unavailableReason: "当前不可售，请移除" };
    }
    // 称重菜顾客可自助下单：金额由员工称重后录入，购物车保留行但 lineAmount=0，仅展示单价/单位
    let invalidReason: string | null = null;
    let skuName: string | null = null;
    let adjust = 0;
    const skusForGoods = skusByGoods.get(found.g.id) ?? [];
    if (skusForGoods.length > 0) {
      const sku = skusForGoods.find((s) => s.id === row.skuId);
      if (!sku) {
        invalidReason = "规格已变更，请移除后重新选择";
      } else {
        skuName = sku.name;
        adjust += Number(sku.priceAdjust);
      }
    } else if (row.skuId) {
      invalidReason = "规格已变更，请移除后重新选择";
    }

    const optionNames: string[] = [];
    const chosenByGroup = new Map<string, string[]>();
    for (const id of optionIds) {
      const joined = optionById.get(id);
      if (!joined || joined.grp.goodsId !== found.g.id) {
        invalidReason = "选项已变更，请移除后重新选择";
        break;
      }
      optionNames.push(joined.opt.name);
      adjust += Number(joined.opt.priceAdjust);
      const chosen = chosenByGroup.get(joined.grp.id) ?? [];
      chosen.push(joined.opt.id);
      chosenByGroup.set(joined.grp.id, chosen);
    }
    if (!invalidReason) {
      for (const grp of groupsByGoods.get(found.g.id) ?? []) {
        const chosen = chosenByGroup.get(grp.id) ?? [];
        if (grp.selectMode === "SINGLE" && chosen.length > 1) {
          invalidReason = "选项已变更，请移除后重新选择";
          break;
        }
        if (grp.required && chosen.length === 0) {
          invalidReason = "必选选项缺失，请移除后重新选择";
          break;
        }
      }
    }

    const basePrice = Number(found.sg.price);
    const unitPrice = invalidReason ? money(basePrice) : money(basePrice + adjust);
    const isWeighted = found.g.pricingType === "WEIGHTED";
    // 称重菜金额由员工称重后填写，顾客端购物车不计金额（lineAmount=0），只展示单价/单位
    const lineAmount = invalidReason || isWeighted ? 0 : money(unitPrice * row.quantity);
    return {
      ...base,
      skuName,
      optionNames,
      unitPrice,
      lineAmount,
      available: invalidReason === null,
      unavailableReason: invalidReason,
    };
  });
}

/** 读取指定会话购物车（不校验游客上下文，内部复用；viewerGuestId 用于计算「我/同桌添加」归属） */
export async function readCart(
  storeId: string,
  sessionId: string,
  viewerGuestId?: string,
): Promise<ConsumerCart> {
  const [cartRow] = await db
    .select()
    .from(sessionCarts)
    .where(eq(sessionCarts.sessionId, sessionId))
    .limit(1);
  const rows = await db
    .select()
    .from(sessionCartItems)
    .where(eq(sessionCartItems.sessionId, sessionId))
    .orderBy(asc(sessionCartItems.createdAt), asc(sessionCartItems.id));
  const items = await priceCartRows(storeId, rows, viewerGuestId);
  const totalAmount = money(items.filter((i) => i.available).reduce((s, i) => s + i.lineAmount, 0));
  return {
    sessionId,
    version: cartRow?.version ?? 0,
    itemCount: items.reduce((s, i) => s + i.quantity, 0),
    totalAmount,
    hasUnavailable: items.some((i) => !i.available),
    items,
  };
}

/** 顾客读取当前桌购物车 */
export async function getConsumerCart(): Promise<ConsumerCart> {
  const guest = requireGuestContext();
  return readCart(guest.storeId, guest.sessionId, guest.guestId);
}

async function emitCartUpdated(
  storeId: string,
  sessionId: string,
  actorGuestId?: string,
): Promise<ConsumerCart> {
  const cart = await readCart(storeId, sessionId, actorGuestId);
  emitToConsumerSession(sessionId, SOCKET_EVENTS.CONSUMER_CART_UPDATED, {
    storeId,
    sessionId,
    version: cart.version,
    actorGuestId: actorGuestId ?? null,
    reason: "CART_CHANGED",
  });
  return cart;
}

/** 加购（同配置同备注合并数量；售罄/下架/含不可用选项拒加） */
export async function addConsumerCartItem(input: ConsumerCartAddInput): Promise<ConsumerCart> {
  const guest = requireGuestContext();
  const remark = normalizeRemark(input.remark);
  const optionIds = normalizeOptionIds(input.optionIds);
  const changed = await db.transaction(async (tx) => {
    await lockWritableSessionTx(tx, guest.sessionId, guest.storeId);
    if (!(await claimOpTx(tx, input.opId, guest.sessionId))) return false;
    const cart = await lockCartTx(tx, guest.sessionId, guest.storeId);
    const pricingType = await assertSelectionAddableTx(tx, guest.storeId, { ...input, optionIds });
    // 称重菜按份下单、每份独立称重计价：数量固定为 1，不与同款合并
    const addQty = pricingType === "WEIGHTED" ? 1 : input.quantity;

    const existingRows = await tx
      .select()
      .from(sessionCartItems)
      .where(eq(sessionCartItems.sessionId, guest.sessionId));
    const key = lineKey({
      storeGoodsId: input.storeGoodsId,
      skuId: input.skuId ?? null,
      optionIds,
      remark,
    });
    const matched = existingRows.find(
      (r) =>
        lineKey({
          storeGoodsId: r.storeGoodsId,
          skuId: r.skuId,
          optionIds: normalizeOptionIds(r.optionIds),
          remark: r.remark,
        }) === key,
    );
    if (matched) {
      if (pricingType === "WEIGHTED") {
        throw new BusinessError(
          ERROR_CODES.VALIDATION_FAILED,
          "购物车已有同款称重菜，称重菜每份需单独称重；请先提交本轮订单后再加",
          409,
        );
      }
      const nextQty = matched.quantity + addQty;
      if (nextQty > CONSUMER_CART_MAX_QUANTITY) {
        throw new BusinessError(
          ERROR_CODES.VALIDATION_FAILED,
          `单个菜品最多点 ${CONSUMER_CART_MAX_QUANTITY} 份`,
          400,
        );
      }
      await tx
        .update(sessionCartItems)
        .set({
          quantity: nextQty,
          // 同桌另一人追加同配置：合并后不再归属单个人；同一人继续加保持原归属
          createdByGuest: matched.createdByGuest === guest.guestId ? matched.createdByGuest : null,
          updatedAt: new Date(),
        })
        .where(eq(sessionCartItems.id, matched.id));
    } else {
      await tx.insert(sessionCartItems).values({
        sessionId: guest.sessionId,
        storeGoodsId: input.storeGoodsId,
        skuId: input.skuId ?? null,
        optionIds,
        quantity: addQty,
        remark,
        createdByGuest: guest.guestId,
      });
    }
    await bumpCartTx(tx, guest.sessionId, cart);
    return true;
  });
  return changed
    ? emitCartUpdated(guest.storeId, guest.sessionId, guest.guestId)
    : readCart(guest.storeId, guest.sessionId, guest.guestId);
}

/** 修改数量/备注（行必须属于当前桌会话） */
export async function updateConsumerCartItem(
  itemId: string,
  input: ConsumerCartUpdateInput,
): Promise<ConsumerCart> {
  const guest = requireGuestContext();
  const changed = await db.transaction(async (tx) => {
    await lockWritableSessionTx(tx, guest.sessionId, guest.storeId);
    if (!(await claimOpTx(tx, input.opId, guest.sessionId))) return false;
    const cart = await lockCartTx(tx, guest.sessionId, guest.storeId);
    const [item] = await tx
      .select()
      .from(sessionCartItems)
      .where(and(eq(sessionCartItems.id, itemId), eq(sessionCartItems.sessionId, guest.sessionId)))
      .limit(1);
    if (!item) throw new BusinessError(ERROR_CODES.NOT_FOUND, "购物车菜品不存在", 404);
    const [selection] = await tx
      .select({ pricingType: goods.pricingType })
      .from(storeGoods)
      .innerJoin(goods, eq(goods.id, storeGoods.goodsId))
      .where(eq(storeGoods.id, item.storeGoodsId))
      .limit(1);
    const patch: Partial<typeof sessionCartItems.$inferInsert> = { updatedAt: new Date() };
    // 称重菜数量固定 1（每份独立称重），只允许改备注
    if (input.quantity !== undefined) {
      patch.quantity = selection?.pricingType === "WEIGHTED" ? 1 : input.quantity;
    }
    if (input.remark !== undefined) patch.remark = normalizeRemark(input.remark);
    await tx.update(sessionCartItems).set(patch).where(eq(sessionCartItems.id, itemId));
    await bumpCartTx(tx, guest.sessionId, cart);
    return true;
  });
  return changed
    ? emitCartUpdated(guest.storeId, guest.sessionId, guest.guestId)
    : readCart(guest.storeId, guest.sessionId, guest.guestId);
}

/** 删除一行（幂等：行不存在也返回当前购物车） */
export async function removeConsumerCartItem(itemId: string, opId: string): Promise<ConsumerCart> {
  const guest = requireGuestContext();
  const changed = await db.transaction(async (tx) => {
    await lockWritableSessionTx(tx, guest.sessionId, guest.storeId);
    if (!(await claimOpTx(tx, opId, guest.sessionId))) return false;
    const cart = await lockCartTx(tx, guest.sessionId, guest.storeId);
    const deleted = await tx
      .delete(sessionCartItems)
      .where(and(eq(sessionCartItems.id, itemId), eq(sessionCartItems.sessionId, guest.sessionId)))
      .returning({ id: sessionCartItems.id });
    if (deleted.length === 0) return false;
    await bumpCartTx(tx, guest.sessionId, cart);
    return true;
  });
  return changed
    ? emitCartUpdated(guest.storeId, guest.sessionId, guest.guestId)
    : readCart(guest.storeId, guest.sessionId, guest.guestId);
}

/** 清空当前桌购物车 */
export async function clearConsumerCart(opId: string): Promise<ConsumerCart> {
  const guest = requireGuestContext();
  const changed = await db.transaction(async (tx) => {
    await lockWritableSessionTx(tx, guest.sessionId, guest.storeId);
    if (!(await claimOpTx(tx, opId, guest.sessionId))) return false;
    const cart = await lockCartTx(tx, guest.sessionId, guest.storeId);
    const deleted = await tx
      .delete(sessionCartItems)
      .where(eq(sessionCartItems.sessionId, guest.sessionId))
      .returning({ id: sessionCartItems.id });
    if (deleted.length === 0) return false;
    await bumpCartTx(tx, guest.sessionId, cart);
    return true;
  });
  return changed
    ? emitCartUpdated(guest.storeId, guest.sessionId, guest.guestId)
    : readCart(guest.storeId, guest.sessionId, guest.guestId);
}
