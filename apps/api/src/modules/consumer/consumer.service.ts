/**
 * 顾客扫码点单读模型与扫码入口（公开接口）：
 * - resolveConsumerQr：验签桌码 → 门店/桌台/配置校验 → 已有 OPEN 会话直接加入，无会话时按人数自助开台；
 * - buildConsumerMenu：门店在售/沽空菜单（分类/规格/选项组），称重菜标记不可自助下单；
 * - buildConsumerSession：本桌会话公开读模型（门店公开信息、订单轮次、有效量额、售后摘要）；
 * 只输出顾客可见字段，不暴露员工姓名/成本/内部备注原因等员工端字段。
 */
import { randomUUID } from "node:crypto";
import {
  CONSUMER_DEFAULT_CLIENT_PLATFORM,
  ERROR_CODES,
  SELF_SERVICE_NAME,
  dishSaleWindowSchema,
  type ConsumerClientPlatform,
  type DishSaleWindow,
  type ConsumerMenu,
  type ConsumerOrder,
  type ConsumerOrderItem,
  type ConsumerQrResolveInput,
  type ConsumerQrResolveResult,
  type ConsumerSession,
  type ConsumerStorePublic,
  type ModifierSnapshot,
  type StoreConsumerSettings,
} from "@restaurant/shared";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import { signGuestToken } from "../../core/auth/guest-jwt.js";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { adjustmentRepo } from "../order/order-adjustment.repo.js";
import { orderRepo } from "../order/order.repo.js";
import { categories, goods, storeGoods, stores } from "../store/store.table.js";
import { storeRepo } from "../store/store.repo.js";
import { goodsSkus, optionGroups, options } from "../store/goods-option.table.js";
import { storeDishProfiles } from "../dish/dish.table.js";
import { consumerMemberRepo } from "./consumer-member.repo.js";
import { sessionRepo } from "../session/table-session.repo.js";
import { verifyTableQrSignature } from "../session/table-qr.service.js";
import {
  loadStoreConsumerSettings,
  mapStoreConsumerSettingsRow,
} from "./consumer.config.service.js";
import { storeConsumerSettings } from "./consumer.table.js";

function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

/** 门店公开信息（不返回内部经营配置） */
async function getPublicStore(storeId: string) {
  const store = await storeRepo.findById(storeId);
  if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);
  return store;
}

function toConsumerStorePublic(
  store: Awaited<ReturnType<typeof getPublicStore>>,
  settings: StoreConsumerSettings,
): ConsumerStorePublic {
  return {
    id: store.id,
    name: store.name,
    address: store.address,
    phone: store.phone,
    businessHours: store.businessHours,
    orderingEnabled: settings.orderingEnabled,
    inquiryEnabled: settings.inquiryEnabled,
    themePreset: settings.themePreset,
    templateKey: settings.templateKey,
    logoUrl: settings.logoUrl,
    coverUrl: settings.coverUrl,
    heroTitle: settings.heroTitle,
    accentColor: settings.accentColor,
    announcement: settings.announcement,
  };
}

/** 公开门店目录：仅返回营业中且已开启扫码点单的门店（多门店定位/手动选择入口） */
export async function listConsumerPublicStores(): Promise<ConsumerStorePublic[]> {
  const rows = await db
    .select({ store: stores, settings: storeConsumerSettings })
    .from(stores)
    .innerJoin(storeConsumerSettings, eq(storeConsumerSettings.storeId, stores.id))
    .where(
      and(
        eq(stores.status, "ACTIVE"),
        or(
          eq(storeConsumerSettings.orderingEnabled, true),
          eq(storeConsumerSettings.inquiryEnabled, true),
        ),
      ),
    )
    .orderBy(asc(stores.name));
  return rows.map((r) =>
    toConsumerStorePublic(r.store, mapStoreConsumerSettingsRow(r.store.id, r.settings)),
  );
}

/** 公开门店详情（预览页/切换门店用；未营业/未开启点单也返回基本信息，由前端提示） */
export async function getConsumerPublicStore(storeId: string): Promise<ConsumerStorePublic> {
  const store = await getPublicStore(storeId);
  if (store.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在或已停业", 404);
  }
  const settings = await loadStoreConsumerSettings(storeId);
  return toConsumerStorePublic(store, settings);
}

/** 本桌会话公开读模型：顾客端订单/进度页与汇总卡片的数据来源 */
export async function buildConsumerSession(sessionId: string): Promise<ConsumerSession> {
  const joined = await sessionRepo.findWithTable(sessionId);
  if (!joined) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台会话不存在", 404);
  const { session, tableName, zone } = joined;
  const [store, settings, orders] = await Promise.all([
    getPublicStore(session.storeId),
    loadStoreConsumerSettings(session.storeId),
    orderRepo.listBySession(sessionId),
  ]);

  const orderIds = orders.map((o) => o.id);
  const [itemsMap, adjustmentsMap] = await Promise.all([
    orderRepo.listItemsByOrderIds(orderIds),
    adjustmentRepo.listByOrderIds(orderIds),
  ]);

  const rounds: ConsumerOrder[] = orders.map((order, index) => {
    const itemRows = itemsMap.get(order.id) ?? [];
    const items: ConsumerOrderItem[] = itemRows.map((it) => {
      const modifiers = (it.modifiersSnapshot ?? []) as ModifierSnapshot[];
      const effectiveQuantity = Math.max(0, it.quantity - (it.voidedQuantity ?? 0));
      const effectiveAmount = money(
        Math.max(0, Number(it.lineAmount) - Number(it.voidedAmount ?? 0)),
      );
      return {
        id: it.id,
        goodsName: it.goodsName,
        skuName: it.skuName,
        optionNames: modifiers.map((m) => m.optionName),
        pricingType: it.pricingType as "FIXED" | "WEIGHTED",
        unit: it.unit,
        weight: it.weight === null || it.weight === undefined ? null : Number(it.weight),
        quantity: it.quantity,
        effectiveQuantity,
        voidedQuantity: it.voidedQuantity ?? 0,
        unitPrice: Number(it.unitPrice),
        lineAmount: Number(it.lineAmount),
        effectiveAmount,
        remark: it.remark,
      };
    });

    const adjustmentRows = adjustmentsMap.get(order.id) ?? [];
    const adjustments = adjustmentRows.map((a) => ({
      type: a.type as ConsumerOrder["adjustments"][number]["type"],
      amount: Number(a.amount),
    }));
    const adjustmentAmount = money(adjustments.reduce((sum, a) => sum + a.amount, 0));
    const totalAmount = money(Number(order.totalAmount));
    const cancelled = order.status === "CANCELLED";
    const netAmount = cancelled ? 0 : money(Math.max(0, totalAmount - adjustmentAmount));
    const paidAmount =
      !cancelled && ["PAID", "PREPARING", "COMPLETED"].includes(order.status) ? netAmount : 0;
    const unpaidAmount = !cancelled && order.status === "CREATED" ? netAmount : 0;

    return {
      orderId: order.id,
      orderNo: order.orderNo,
      roundNo: index + 1,
      isAddOn: index > 0,
      status: order.status as ConsumerOrder["status"],
      totalAmount,
      adjustmentAmount,
      netAmount,
      paidAmount,
      unpaidAmount,
      paymentMethod: order.paymentMethod as ConsumerOrder["paymentMethod"],
      source: (order.source ?? "STAFF") as ConsumerOrder["source"],
      remark: order.remark,
      createdAt: order.createdAt.toISOString(),
      paidAt: order.paidAt ? order.paidAt.toISOString() : null,
      holdAt: order.holdAt ? order.holdAt.toISOString() : null,
      calledAt: order.calledAt ? order.calledAt.toISOString() : null,
      items,
      adjustments,
    };
  });

  const activeOrders = rounds.filter((o) => o.status !== "CANCELLED");
  const totals = {
    orderCount: activeOrders.length,
    totalAmount: money(activeOrders.reduce((s, o) => s + o.totalAmount, 0)),
    adjustmentAmount: money(activeOrders.reduce((s, o) => s + o.adjustmentAmount, 0)),
    netAmount: money(activeOrders.reduce((s, o) => s + o.netAmount, 0)),
    paidAmount: money(activeOrders.reduce((s, o) => s + o.paidAmount, 0)),
    unpaidAmount: money(activeOrders.reduce((s, o) => s + o.unpaidAmount, 0)),
  };

  return {
    id: session.id,
    storeId: session.storeId,
    tableName,
    zone,
    status: session.status as ConsumerSession["status"],
    partySize: session.partySize,
    openedAt: session.openedAt.toISOString(),
    settledAt: session.settledAt ? session.settledAt.toISOString() : null,
    closedAt: session.closedAt ? session.closedAt.toISOString() : null,
    store: toConsumerStorePublic(store, settings),
    settings: {
      // 总开关关闭时也视为暂停接单：顾客端不能再写入，但可查看已有订单。
      // 代客模式（员工换票）例外：员工在桌边点单不受「顾客扫码」总开关限制，只受暂停接单影响。
      acceptingOrders:
        settings.acceptingOrders &&
        (settings.orderingEnabled || Boolean(getContext().guestStaffId)),
      announcement: settings.announcement,
      orderTiming: store.kitchenPrintTiming as ConsumerSession["settings"]["orderTiming"],
    },
    totals,
    orders: rounds,
  };
}

/** 顾客菜单读模型：在售 + 沽清展示；停用/下架不返回；称重菜可自助下单（金额由员工称重后录入） */
/**
 * 门店经营档案中「顾客可见」的受控投影：
 * - portionNote（本店出品口径说明）与 saleWindows（可售时段）进入顾客菜单；
 * - practiceNote（内部做法备注）、comboGoodsIds（套餐关系）不进顾客菜单；
 * - 脏数据按安全解析跳过，不让单条档案影响整份菜单。
 */
function consumerStoreFields(data: unknown): {
  portionNote: string | null;
  saleWindows: DishSaleWindow[];
} {
  const raw = (data ?? {}) as Record<string, unknown>;
  const portionNote =
    typeof raw.portionNote === "string" && raw.portionNote.trim()
      ? raw.portionNote.trim()
      : null;
  const saleWindows: DishSaleWindow[] = [];
  if (Array.isArray(raw.saleWindows)) {
    for (const candidate of raw.saleWindows) {
      const parsed = dishSaleWindowSchema.safeParse(candidate);
      if (parsed.success) saleWindows.push(parsed.data);
    }
  }
  return { portionNote, saleWindows };
}

export async function buildConsumerMenu(storeId: string): Promise<ConsumerMenu> {
  const store = await getPublicStore(storeId);
  const [categoryRows, allGoodsRows] = await Promise.all([
    db
      .select()
      .from(categories)
      .where(eq(categories.status, "ACTIVE"))
      .orderBy(asc(categories.sortOrder), asc(categories.createdAt)),
    db
      .select({ sg: storeGoods, g: goods })
      .from(storeGoods)
      .innerJoin(goods, eq(goods.id, storeGoods.goodsId))
      .where(
        and(
          eq(storeGoods.storeId, storeId),
          inArray(storeGoods.status, ["ON_SALE", "SOLD_OUT"]),
          eq(goods.status, "ENABLED"),
        ),
      )
      .orderBy(asc(storeGoods.createdAt)),
  ]);

  const activeCategoryIds = new Set(categoryRows.map((c) => c.id));
  const goodsRows = allGoodsRows.filter(
    (r) => !r.g.categoryId || activeCategoryIds.has(r.g.categoryId),
  );
  const goodsIds = [...new Set(goodsRows.map((r) => r.g.id))];
  const [skuRows, groupRows, optionRows, profileRows] = goodsIds.length
    ? await Promise.all([
        db
          .select()
          .from(goodsSkus)
          .where(and(inArray(goodsSkus.goodsId, goodsIds), eq(goodsSkus.status, "ENABLED")))
          .orderBy(asc(goodsSkus.sortOrder), asc(goodsSkus.createdAt)),
        db
          .select()
          .from(optionGroups)
          .where(and(inArray(optionGroups.goodsId, goodsIds), eq(optionGroups.status, "ENABLED")))
          .orderBy(asc(optionGroups.sortOrder), asc(optionGroups.createdAt)),
        db
          .select({ opt: options, grp: optionGroups })
          .from(options)
          .innerJoin(optionGroups, eq(optionGroups.id, options.groupId))
          .where(and(inArray(optionGroups.goodsId, goodsIds), eq(options.status, "ENABLED")))
          .orderBy(asc(options.sortOrder), asc(options.createdAt)),
        db
          .select()
          .from(storeDishProfiles)
          .where(
            and(eq(storeDishProfiles.storeId, storeId), inArray(storeDishProfiles.goodsId, goodsIds)),
          ),
      ])
    : [[], [], [], []];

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
  const optionsByGroup = new Map<string, Array<(typeof optionRows)[number]["opt"]>>();
  for (const row of optionRows) {
    const list = optionsByGroup.get(row.grp.id) ?? [];
    list.push(row.opt);
    optionsByGroup.set(row.grp.id, list);
  }
  const storeFieldsByGoods = new Map(profileRows.map((p) => [p.goodsId, consumerStoreFields(p.data)]));

  const latest = new Date(
    Math.max(
      0,
      ...goodsRows.map((r) => Math.max(r.sg.updatedAt.getTime(), r.g.updatedAt.getTime())),
      ...categoryRows.map((c) => c.updatedAt.getTime()),
      ...groupRows.map((g) => g.updatedAt.getTime()),
      ...skuRows.map((s) => s.updatedAt.getTime()),
      ...optionRows.map((r) => r.opt.updatedAt.getTime()),
      ...profileRows.map((p) => p.updatedAt.getTime()),
    ),
  );

  return {
    storeId,
    storeName: store.name,
    categories: categoryRows.map((c) => ({
      id: c.id,
      name: c.name,
      parentId: c.parentId,
      sortOrder: c.sortOrder,
    })),
    items: goodsRows.map(({ sg, g }) => {
      const soldOut = sg.status === "SOLD_OUT";
      const orderable = !soldOut;
      return {
        storeGoodsId: sg.id,
        goodsId: g.id,
        name: g.name,
        description: g.description,
        imageUrl: g.imageUrl,
        categoryId: g.categoryId,
        pricingType: g.pricingType as "FIXED" | "WEIGHTED",
        unit: g.unit,
        price: Number(sg.price),
        status: sg.status as "ON_SALE" | "SOLD_OUT",
        soldOut,
        orderable,
        orderableReason: soldOut ? "已售罄" : null,
        ...(storeFieldsByGoods.get(g.id) ?? { portionNote: null, saleWindows: [] }),
        skus: (skusByGoods.get(g.id) ?? []).map((s) => ({
          id: s.id,
          name: s.name,
          priceAdjust: Number(s.priceAdjust),
        })),
        optionGroups: (groupsByGoods.get(g.id) ?? []).map((grp) => ({
          id: grp.id,
          name: grp.name,
          selectMode: grp.selectMode as "SINGLE" | "MULTIPLE",
          required: grp.required,
          options: (optionsByGroup.get(grp.id) ?? []).map((opt) => ({
            id: opt.id,
            name: opt.name,
            priceAdjust: Number(opt.priceAdjust),
          })),
        })),
      };
    }),
    version: String(latest.getTime()),
  };
}

/**
 * 扫码解析：
 * - 验签失败 403；桌台停用/待清台 409；门店未开启/总开关关闭 409；
 * - 已有 OPEN 会话：直接加入（created=false），不再要求人数与自助开台开关；
 * - 无会话：allowSelfOpen=false 拒绝；未传人数返回 needPartySize；传人数则开台（source=QR）。
 */
export async function resolveConsumerQr(
  input: ConsumerQrResolveInput,
  memberId?: string | null,
): Promise<ConsumerQrResolveResult> {
  verifyTableQrSignature(input.storeId, input.tableId, input.signature);
  const channel: ConsumerClientPlatform = input.clientPlatform ?? CONSUMER_DEFAULT_CLIENT_PLATFORM;

  const [table, store, settings] = await Promise.all([
    sessionRepo.findTableById(input.tableId),
    storeRepo.findById(input.storeId),
    loadStoreConsumerSettings(input.storeId),
  ]);
  if (!table || table.storeId !== input.storeId) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台不存在或不属于该门店", 404);
  }
  if (!store || store.status !== "ACTIVE") {
    throw new BusinessError(
      ERROR_CODES.CONSUMER_ORDERING_DISABLED,
      "本店暂未开放扫码点单，请联系服务员",
      409,
    );
  }
  if (!settings.orderingEnabled) {
    throw new BusinessError(
      ERROR_CODES.CONSUMER_ORDERING_DISABLED,
      "本店暂未开放扫码点单，请联系服务员",
      409,
    );
  }
  if (table.status !== "ENABLED") {
    throw new BusinessError(ERROR_CODES.CONFLICT, "该桌台已停用，请联系服务员", 409);
  }

  const storePublic = toConsumerStorePublic(store, settings);
  const tablePublic = {
    id: table.id,
    name: table.name,
    zone: table.zone,
    capacity: table.capacity,
  };

  const existing = await sessionRepo.findActiveByTable(input.tableId);
  if (existing) {
    if (existing.status === "SETTLED") {
      throw new BusinessError(
        ERROR_CODES.TABLE_PENDING_CLEAN,
        "该桌正在结账清台，请稍候或联系服务员",
        409,
      );
    }
    return issueResolvedSession(existing.id, existing.storeId, false, channel, memberId ?? null);
  }

  if (!settings.allowSelfOpen) {
    throw new BusinessError(ERROR_CODES.SELF_OPEN_DISABLED, "请告知服务员开台后再扫码点单", 409);
  }
  if (!settings.acceptingOrders) {
    throw new BusinessError(
      ERROR_CODES.CONSUMER_ORDERING_PAUSED,
      "本店暂时停止接单，请稍后再试",
      409,
    );
  }
  if (!input.partySize) {
    return { needPartySize: true, store: storePublic, table: tablePublic };
  }

  let result: { sessionId: string; created: boolean };
  try {
    result = await db.transaction(async (tx) => {
      const lockedTable = await sessionRepo.lockTableInTx(tx, input.tableId);
      if (!lockedTable || lockedTable.storeId !== input.storeId) {
        throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台不存在或不属于该门店", 404);
      }
      if (lockedTable.status !== "ENABLED") {
        throw new BusinessError(ERROR_CODES.CONFLICT, "该桌台已停用，请联系服务员", 409);
      }
      const occupied = await sessionRepo.findActiveByTableInTx(tx, input.tableId);
      if (occupied) {
        if (occupied.status === "SETTLED") {
          throw new BusinessError(
            ERROR_CODES.TABLE_PENDING_CLEAN,
            "该桌正在结账清台，请稍候或联系服务员",
            409,
          );
        }
        return { sessionId: occupied.id, created: false };
      }
      const row = await sessionRepo.insertInTx(tx, {
        storeId: input.storeId,
        tableId: input.tableId,
        status: "OPEN",
        partySize: input.partySize!,
        openedBy: null,
        openedByName: SELF_SERVICE_NAME,
        source: "QR",
        remark: null,
      });
      return { sessionId: row.id, created: true };
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      const winner = await sessionRepo.findActiveByTable(input.tableId);
      if (winner?.status === "OPEN") {
        result = { sessionId: winner.id, created: false };
      } else if (winner?.status === "SETTLED") {
        throw new BusinessError(
          ERROR_CODES.TABLE_PENDING_CLEAN,
          "该桌正在结账清台，请稍候或联系服务员",
          409,
        );
      } else {
        throw err;
      }
    } else {
      throw err;
    }
  }

  return issueResolvedSession(
    result.sessionId,
    input.storeId,
    result.created,
    channel,
    memberId ?? null,
  );
}

async function issueResolvedSession(
  sessionId: string,
  storeId: string,
  created: boolean,
  channel: ConsumerClientPlatform,
  memberId: string | null,
): Promise<ConsumerQrResolveResult> {
  const guestId = randomUUID();
  // 扫码带入的会员令牌：仅会员仍 ACTIVE 才写入 mid，否则按游客签发
  const member = memberId ? await consumerMemberRepo.findById(memberId) : null;
  const activeMemberId = member?.status === "ACTIVE" ? member.id : null;
  const { token, expiresAt } = signGuestToken({
    guestId,
    storeId,
    sessionId,
    memberId: activeMemberId,
    channel,
  });
  const session = await buildConsumerSession(sessionId);
  return {
    needPartySize: false,
    guestToken: token,
    guestId,
    expiresAt,
    created,
    session,
  };
}

/** 内部工具：供购物车模块复用 */
export { money };
