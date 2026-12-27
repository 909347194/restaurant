/**
 * 应付账款 + 供应商主数据服务。
 *
 * 闭环：
 * 1. 采购单审核入库（库存侧，同事务）→ `createPayableForPurchaseTx` 生成一条应付；
 * 2. 总部财务在管理端「应付账款」登记付款（可分次），状态由已付合计推导；
 * 3. 汇总：区间新增应付 / 区间付款 / 累计未付余额（按门店、按供应商）。
 *
 * 口径：应付不重复进损益——食材成本在审核入库时已进库存与成本报表，
 * 这里只回答「还欠供应商多少、本期付了多少现金」。
 */
import { eq, sql } from "drizzle-orm";
import { ERROR_CODES } from "@restaurant/shared";
import type {
  CreatePayablePaymentInput,
  CreateSupplierInput,
  ListPayablesQuery,
  ListSuppliersQuery,
  Payable,
  PayableList,
  PayablePayment,
  PayableStatus,
  PayableSummary,
  Supplier,
  SupplierList,
  UpdateSupplierInput,
} from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { employeeRepo } from "../employee/employee.repo.js";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { payableRepo, type PayableListRow } from "./payable.repo.js";
import { payablePayments, payables, type PayablePaymentRow, type PayableRow, type SupplierRow } from "./payable.table.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const toISODate = (d: Date): string => new Date(d.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
const money = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
const yuan = (cents: number): string => (cents / 100).toFixed(2);

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** 缺省区间：近 30 天（含今天），与成本分析、期间费用默认一致。 */
function resolveRange(query: { startDate?: string; endDate?: string }): { startDate: string; endDate: string } {
  const endDate = query.endDate ?? toISODate(new Date());
  const startDate = query.startDate ?? toISODate(new Date(Date.parse(`${endDate}T00:00:00Z`) - 29 * DAY_MS));
  return { startDate, endDate };
}

async function currentOperator(): Promise<{ id: string; name: string }> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const operator = await employeeRepo.findById(ctx.userId);
  if (!operator) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "操作人不存在", 401);
  return { id: operator.id, name: operator.name };
}

function toSupplier(row: SupplierRow, payableTotal: string, unpaidBalance: string): Supplier {
  return {
    id: row.id,
    name: row.name,
    contactName: row.contactName,
    phone: row.phone,
    note: row.note,
    status: row.status as Supplier["status"],
    payableTotal: money(Number(payableTotal)),
    unpaidBalance: money(Number(unpaidBalance)),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toPayment(row: PayablePaymentRow): PayablePayment {
  return {
    id: row.id,
    payableId: row.payableId,
    amount: money(Number(row.amount)),
    paidOn: row.paidOn,
    method: row.method,
    note: row.note,
    operatorName: row.operatorName,
    createdAt: row.createdAt.toISOString(),
  };
}

function toPayable(
  row: PayableRow & { storeName: string; paidAmount: string },
  payments: PayablePayment[],
): Payable {
  const amount = money(Number(row.amount));
  const paidAmount = money(Number(row.paidAmount ?? 0));
  return {
    id: row.id,
    storeId: row.storeId,
    storeName: row.storeName,
    supplierId: row.supplierId,
    supplierName: row.supplierName || "未指定供应商",
    purchaseOrderId: row.purchaseOrderId,
    purchaseOrderNo: row.purchaseOrderNo,
    amount,
    paidAmount,
    balance: money(amount - paidAmount),
    status: row.status as PayableStatus,
    bizDate: row.bizDate,
    note: row.note,
    payments,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ---------- 供应商 ----------

export async function listSuppliers(query: ListSuppliersQuery): Promise<SupplierList> {
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? 20;
  const { rows, total } = await payableRepo.listSuppliers({
    keyword: query.keyword,
    status: query.status,
    offset: (page - 1) * pageSize,
    limit: pageSize,
  });
  return { list: rows.map((r) => toSupplier(r, r.payableTotal, r.unpaidBalance)), total };
}

export async function createSupplier(input: CreateSupplierInput): Promise<Supplier> {
  const exist = await payableRepo.findSupplierByName(input.name);
  if (exist) throw new BusinessError(ERROR_CODES.CONFLICT, "同名供应商已存在", 409);
  const operator = await currentOperator();
  const row = await payableRepo.insertSupplier({
    name: input.name,
    contactName: input.contactName ?? "",
    phone: input.phone ?? "",
    note: input.note ?? "",
    createdBy: operator.id,
    createdByName: operator.name,
  });
  return toSupplier(row, "0", "0");
}

export async function updateSupplier(id: string, patch: UpdateSupplierInput): Promise<Supplier> {
  const existing = await payableRepo.findSupplierById(id);
  if (!existing) throw new BusinessError(ERROR_CODES.NOT_FOUND, "供应商不存在", 404);
  if (patch.name && patch.name !== existing.name) {
    const dup = await payableRepo.findSupplierByName(patch.name);
    if (dup) throw new BusinessError(ERROR_CODES.CONFLICT, "同名供应商已存在", 409);
  }
  const updated = await payableRepo.updateSupplier(id, {
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.contactName !== undefined ? { contactName: patch.contactName } : {}),
    ...(patch.phone !== undefined ? { phone: patch.phone } : {}),
    ...(patch.note !== undefined ? { note: patch.note } : {}),
    ...(patch.status !== undefined ? { status: patch.status } : {}),
  });
  if (!updated) throw new BusinessError(ERROR_CODES.NOT_FOUND, "供应商不存在", 404);
  const sum = (await payableRepo.sumBySupplierIds([id])).get(id);
  return toSupplier(updated, sum?.total ?? "0", sum?.unpaid ?? "0");
}

// ---------- 应付 ----------

export async function listPayables(query: ListPayablesQuery): Promise<PayableList> {
  const { startDate, endDate } = resolveRange(query);
  const scope = await resolveStoreScope();
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  if (scope.storeIds.length === 0) {
    return { range: { startDate, endDate }, list: [], total: 0 };
  }
  const storeIds = query.storeId ? [query.storeId] : scope.storeIds;
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? 20;
  const { rows, total } = await payableRepo.list({
    from: startDate,
    to: endDate,
    storeIds,
    supplierId: query.supplierId,
    status: query.status,
    offset: (page - 1) * pageSize,
    limit: pageSize,
  });

  // 列表直接带付款明细（一张单通常 1~3 笔），避免前端逐行再请求
  const paymentRows = await payableRepo.listPaymentsFor(rows.map((r) => r.id));
  const byPayable = new Map<string, PayablePayment[]>();
  for (const p of paymentRows) {
    const list = byPayable.get(p.payableId) ?? [];
    list.push(toPayment(p));
    byPayable.set(p.payableId, list);
  }

  return {
    range: { startDate, endDate },
    list: rows.map((r: PayableListRow) => toPayable(r, byPayable.get(r.id) ?? [])),
    total,
  };
}

export async function getPayable(id: string): Promise<Payable> {
  const row = await payableRepo.findById(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "应付记录不存在", 404);
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, row.storeId);
  return toPayable(row, (await payableRepo.listPayments(id)).map(toPayment));
}

/** 登记付款：金额不得超过未付余额；状态按新余额推导（0 → PAID，其余有付款 → PARTIAL）。 */
export async function registerPayablePayment(id: string, input: CreatePayablePaymentInput): Promise<Payable> {
  const scope = await resolveStoreScope();
  const operator = await currentOperator();

  await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(payables).where(eq(payables.id, id)).for("update");
    if (!locked) throw new BusinessError(ERROR_CODES.NOT_FOUND, "应付记录不存在", 404);
    assertStoreInScope(scope, locked.storeId);

    const [paid] = await tx
      .select({ paid: sql<string>`coalesce(sum(${payablePayments.amount}), 0)::text` })
      .from(payablePayments)
      .where(eq(payablePayments.payableId, id));
    const paidCents = Math.round(Number(paid?.paid ?? 0) * 100);
    const amountCents = Math.round(Number(locked.amount) * 100);
    const payCents = Math.round(input.amount * 100);
    const balanceCents = amountCents - paidCents;
    if (balanceCents <= 0) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "该应付已付清，无需再登记付款", 409);
    }
    if (payCents > balanceCents) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        `付款金额超过未付余额（未付 ${yuan(balanceCents)} 元）`,
        400,
      );
    }

    await tx.insert(payablePayments).values({
      payableId: id,
      amount: input.amount.toFixed(2),
      paidOn: input.paidOn,
      method: input.method,
      note: input.note ?? "",
      operatorId: operator.id,
      operatorName: operator.name,
    });

    const nextPaidCents = paidCents + payCents;
    const status: PayableStatus = nextPaidCents >= amountCents ? "PAID" : "PARTIAL";
    await tx.update(payables).set({ status, updatedAt: new Date() }).where(eq(payables.id, id));
  });

  return getPayable(id);
}

// ---------- 汇总 ----------

export async function getPayableSummary(query: ListPayablesQuery): Promise<PayableSummary> {
  const { startDate, endDate } = resolveRange(query);
  const scope = await resolveStoreScope();
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  const storeIds = query.storeId ? [query.storeId] : scope.storeIds;
  if (storeIds.length === 0) {
    return {
      range: { startDate, endDate },
      incurredAmount: 0,
      paidAmount: 0,
      openBalance: 0,
      openCount: 0,
      orderCount: 0,
      supplierCount: 0,
      byStore: [],
      bySupplier: [],
    };
  }

  const [incurred, bySupplierRaw, open] = await Promise.all([
    payableRepo.aggregateIncurred({ from: startDate, to: endDate, storeIds }),
    payableRepo.aggregateBySupplier({ from: startDate, to: endDate, storeIds }),
    payableRepo.openBalance({ storeIds }),
  ]);

  // 区间付款：只按「当前数据范围内的应付」统计付款，避免把别店付款算进来
  const rangeRows = await payableRepo.idsInRange({ from: startDate, to: endDate, storeIds });
  const paymentRows = await payableRepo.listPaymentsInRange({
    payableIds: rangeRows,
    from: startDate,
    to: endDate,
  });
  const paidCents = paymentRows.reduce((sum, p) => sum + Math.round(Number(p.amount) * 100), 0);

  const incurredCents = incurred.reduce((sum, r) => sum + Math.round(Number(r.amount) * 100), 0);
  const orderCount = incurred.reduce((sum, r) => sum + Number(r.orderCount ?? 0), 0);

  return {
    range: { startDate, endDate },
    incurredAmount: money(incurredCents / 100),
    paidAmount: money(paidCents / 100),
    openBalance: money(Number(open.total)),
    openCount: open.count,
    orderCount,
    supplierCount: bySupplierRaw.filter((r) => Number(r.amount) > 0).length,
    byStore: incurred.map((r) => ({
      storeId: r.storeId,
      storeName: r.storeName,
      incurredAmount: money(Number(r.amount)),
      openBalance: money(Number(open.byStore.get(r.storeId) ?? 0)),
    })),
    bySupplier: bySupplierRaw.map((r) => ({
      supplierId: r.supplierId,
      supplierName: r.supplierName,
      incurredAmount: money(Number(r.amount)),
      // 供应商维度累计未付另算太重（需全周期聚合），汇总卡只给区间新增
      openBalance: 0,
    })),
  };
}

// ---------- 库存侧调用：采购审核入库生成应付（同事务） ----------

export async function createPayableForPurchaseTx(
  tx: DbTx,
  input: {
    storeId: string;
    supplierId?: string | null;
    supplierName?: string | null;
    purchaseOrderId: string;
    purchaseOrderNo: string;
    amount: string;
    bizDate: string;
    note?: string | null;
  },
): Promise<void> {
  await tx
    .insert(payables)
    .values({
      storeId: input.storeId,
      supplierId: input.supplierId ?? null,
      supplierName: input.supplierName ?? "",
      purchaseOrderId: input.purchaseOrderId,
      purchaseOrderNo: input.purchaseOrderNo,
      amount: input.amount,
      bizDate: input.bizDate,
      status: "UNPAID",
      note: input.note ?? "",
    })
    .onConflictDoNothing({ target: payables.purchaseOrderId });
}
