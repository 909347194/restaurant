/**
 * payable route：前缀 /api/v1。
 * - /suppliers：供应商主数据（总部财务与超管维护；门店管理层可读，供采购单选供应商）
 * - /payables：应付账款（总部财务与超管看欠款、登记付款；门店不写）
 * 数据范围仍由 store.scope 控制：财务白名单只能看白名单内门店的应付。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requirePermission } from "../auth/auth.middleware.js";
import {
  createSupplierHandler,
  getPayableHandler,
  listPayablesHandler,
  listSuppliersHandler,
  payableSummaryHandler,
  registerPaymentHandler,
  updateSupplierHandler,
} from "./payable.controller.js";

/** 供应商：门店只读，总部写（挂在 /api/v1/suppliers）。 */
export const supplierRouter: Router = Router();
supplierRouter.use(authenticate, requirePasswordChanged);
supplierRouter.get("/", requirePermission(PERMISSIONS.SUPPLIER_READ), listSuppliersHandler);
supplierRouter.post("/", requirePermission(PERMISSIONS.SUPPLIER_MANAGE), createSupplierHandler);
supplierRouter.patch("/:id", requirePermission(PERMISSIONS.SUPPLIER_MANAGE), updateSupplierHandler);

/** 应付：总部财务与超管的账务面（挂在 /api/v1/payables）。 */
export const payableRouter: Router = Router();
payableRouter.use(authenticate, requirePasswordChanged, requirePermission(PERMISSIONS.PAYABLE_MANAGE));
payableRouter.get("/", listPayablesHandler);
// summary 必须注册在 /:id 之前，否则会被当成 id 解析
payableRouter.get("/summary", payableSummaryHandler);
payableRouter.get("/:id", getPayableHandler);
payableRouter.post("/:id/payments", registerPaymentHandler);
