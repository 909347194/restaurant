/**
 * 商品二期业务逻辑：规格 SKU / 选项组 / 选项的维护。
 * 权限（仅超管）在 route 层挂；这里校验商品归属与名称唯一，保证业务自洽。
 */
import {
  ERROR_CODES,
  type CreateGoodsSkuInput,
  type CreateOptionGroupInput,
  type CreateOptionInput,
  type GoodsSku,
  type Option,
  type OptionGroup,
  type UpdateGoodsSkuInput,
  type UpdateOptionGroupInput,
  type UpdateOptionInput,
} from "@restaurant/shared";
import { BusinessError } from "../../core/errors/business.error.js";
import { goodsRepo } from "./store.repo.js";
import { notifyConsumerMenuChangedAllStores } from "./store.service.js";
import { goodsOptionRepo } from "./goods-option.repo.js";
import type {
  GoodsSkuRow,
  OptionGroupRow,
  OptionRow,
} from "./goods-option.table.js";

function toSku(row: GoodsSkuRow): GoodsSku {
  return {
    id: row.id,
    goodsId: row.goodsId,
    code: row.code,
    name: row.name,
    priceAdjust: Number(row.priceAdjust),
    sortOrder: row.sortOrder,
    status: row.status as GoodsSku["status"],
    createdAt: row.createdAt.toISOString(),
  };
}

function toOption(row: OptionRow): Option {
  return {
    id: row.id,
    groupId: row.groupId,
    name: row.name,
    priceAdjust: Number(row.priceAdjust),
    sortOrder: row.sortOrder,
    status: row.status as Option["status"],
    createdAt: row.createdAt.toISOString(),
  };
}

function toGroup(row: OptionGroupRow, opts?: OptionRow[]): OptionGroup {
  return {
    id: row.id,
    goodsId: row.goodsId,
    name: row.name,
    selectMode: row.selectMode as OptionGroup["selectMode"],
    required: row.required,
    sortOrder: row.sortOrder,
    status: row.status as OptionGroup["status"],
    createdAt: row.createdAt.toISOString(),
    ...(opts ? { options: opts.map(toOption) } : {}),
  };
}

function conflict(message: string): never {
  throw new BusinessError(ERROR_CODES.CONFLICT, message, 409);
}

function notFound(message: string): never {
  throw new BusinessError(ERROR_CODES.NOT_FOUND, message, 404);
}

async function ensureGoods(goodsId: string) {
  const goods = await goodsRepo.findById(goodsId);
  if (!goods) notFound("商品不存在");
  return goods;
}

// ---- 规格 SKU ----

export async function listSkus(goodsId: string): Promise<GoodsSku[]> {
  await ensureGoods(goodsId);
  return (await goodsOptionRepo.listSkus(goodsId)).map(toSku);
}

export async function createSku(goodsId: string, input: CreateGoodsSkuInput): Promise<GoodsSku> {
  await ensureGoods(goodsId);
  if ((await goodsOptionRepo.listSkus(goodsId)).some((s) => s.code === input.code)) {
    conflict(`规格编码「${input.code}」已存在`);
  }
  const created = toSku(
    await goodsOptionRepo.insertSku({
      goodsId,
      code: input.code,
      name: input.name,
      priceAdjust: String(input.priceAdjust),
      sortOrder: input.sortOrder,
      status: "ENABLED",
    }),
  );
  await notifyConsumerMenuChangedAllStores();
  return created;
}

export async function updateSku(id: string, input: UpdateGoodsSkuInput): Promise<GoodsSku> {
  const row = await goodsOptionRepo.findSkuById(id);
  if (!row) notFound("规格不存在");
  if (input.name !== undefined && (await goodsOptionRepo.listSkus(row.goodsId)).some((s) => s.id !== id && s.name === input.name)) {
    conflict(`规格名称「${input.name}」已存在`);
  }
  const updated = await goodsOptionRepo.updateSku(id, {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.priceAdjust !== undefined ? { priceAdjust: String(input.priceAdjust) } : {}),
    ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
  });
  await notifyConsumerMenuChangedAllStores();
  return toSku(updated!);
}

export async function deleteSku(id: string): Promise<void> {
  const row = await goodsOptionRepo.findSkuById(id);
  if (!row) notFound("规格不存在");
  // 历史订单行只存快照，溯源 ID 无外键；删除不影响历史数据
  await goodsOptionRepo.deleteSku(id);
  await notifyConsumerMenuChangedAllStores();
}

// ---- 选项组 ----

export async function listGroups(goodsId: string): Promise<OptionGroup[]> {
  await ensureGoods(goodsId);
  const groups = await goodsOptionRepo.listGroups(goodsId);
  const opts = await goodsOptionRepo.listOptionsByGroups(groups.map((g) => g.id));
  return groups.map((g) => toGroup(g, opts.filter((o) => o.groupId === g.id)));
}

export async function createGroup(goodsId: string, input: CreateOptionGroupInput): Promise<OptionGroup> {
  await ensureGoods(goodsId);
  if ((await goodsOptionRepo.listGroups(goodsId)).some((g) => g.name === input.name)) {
    conflict(`选项组「${input.name}」已存在`);
  }
  const created = toGroup(
    await goodsOptionRepo.insertGroup({
      goodsId,
      name: input.name,
      selectMode: input.selectMode,
      required: input.required,
      sortOrder: input.sortOrder,
      status: "ENABLED",
    }),
    [],
  );
  await notifyConsumerMenuChangedAllStores();
  return created;
}

export async function updateGroup(id: string, input: UpdateOptionGroupInput): Promise<OptionGroup> {
  const row = await goodsOptionRepo.findGroupById(id);
  if (!row) notFound("选项组不存在");
  if (input.name !== undefined && (await goodsOptionRepo.listGroups(row.goodsId)).some((g) => g.id !== id && g.name === input.name)) {
    conflict(`选项组「${input.name}」已存在`);
  }
  const updated = await goodsOptionRepo.updateGroup(id, {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.selectMode !== undefined ? { selectMode: input.selectMode } : {}),
    ...(input.required !== undefined ? { required: input.required } : {}),
    ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
  });
  await notifyConsumerMenuChangedAllStores();
  return toGroup(updated!);
}

export async function deleteGroup(id: string): Promise<void> {
  const row = await goodsOptionRepo.findGroupById(id);
  if (!row) notFound("选项组不存在");
  // 组内选项由 DB 外键 CASCADE 删除；历史订单快照不受影响
  await goodsOptionRepo.deleteGroup(id);
  await notifyConsumerMenuChangedAllStores();
}

// ---- 选项 ----

export async function createOption(groupId: string, input: CreateOptionInput): Promise<Option> {
  const group = await goodsOptionRepo.findGroupById(groupId);
  if (!group) notFound("选项组不存在");
  if ((await goodsOptionRepo.listOptionsByGroups([groupId])).some((o) => o.name === input.name)) {
    conflict(`选项「${input.name}」已存在`);
  }
  const created = toOption(
    await goodsOptionRepo.insertOption({
      groupId,
      name: input.name,
      priceAdjust: String(input.priceAdjust),
      sortOrder: input.sortOrder,
      status: "ENABLED",
    }),
  );
  await notifyConsumerMenuChangedAllStores();
  return created;
}

export async function updateOption(id: string, input: UpdateOptionInput): Promise<Option> {
  const row = await goodsOptionRepo.findOptionById(id);
  if (!row) notFound("选项不存在");
  if (input.name !== undefined && (await goodsOptionRepo.listOptionsByGroups([row.groupId])).some((o) => o.id !== id && o.name === input.name)) {
    conflict(`选项「${input.name}」已存在`);
  }
  const updated = await goodsOptionRepo.updateOption(id, {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.priceAdjust !== undefined ? { priceAdjust: String(input.priceAdjust) } : {}),
    ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
  });
  await notifyConsumerMenuChangedAllStores();
  return toOption(updated!);
}

export async function deleteOption(id: string): Promise<void> {
  const row = await goodsOptionRepo.findOptionById(id);
  if (!row) notFound("选项不存在");
  await goodsOptionRepo.deleteOption(id);
  await notifyConsumerMenuChangedAllStores();
}
