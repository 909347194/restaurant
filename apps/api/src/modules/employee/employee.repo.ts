/**
 * employee 数据访问：Drizzle 强类型查询。
 * 员工档案按主键/工号/手机号查；列表支持关键字、状态、角色筛选与分页。
 */
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import type { ListEmployeesQuery } from "@restaurant/shared";
import { db } from "../../infra/db/client.js";
import { stores } from "../store/store.table.js";
import { employees, type EmployeeRow, type NewEmployeeRow } from "./employee.table.js";

export type EmployeePatch = Partial<Omit<NewEmployeeRow, "id" | "employeeNo" | "createdAt">>;

/** 发薪名册查询条件：门店范围 + 可选关键字（工号/姓名/手机号） */
export interface PayrollRosterFilter {
  storeIds: string[];
  /** 跨店查看时带上总部无门店归属员工；指定单店时为 false */
  includeUnassigned: boolean;
  keyword?: string;
}

/** 发薪名册行：员工完整档案列 + 门店名（由 service 解密/映射为 PayrollRosterItem） */
export type PayrollRosterRow = EmployeeRow & { storeName: string | null };

export const employeeRepo = {
  /** 从序列取下一个 11 位工号（全局唯一、递增、不回退） */
  async nextEmployeeNo(): Promise<string> {
    const result = (await db.execute(
      sql`select lpad(nextval('employee_no_seq')::text, 11, '0') as no`,
    )) as unknown as { rows: Array<{ no: string }> };
    const row = result.rows[0];
    if (!row) throw new Error("生成工号失败：序列无返回");
    return row.no;
  },

  async findById(id: string): Promise<EmployeeRow | null> {
    const [row] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
    return row ?? null;
  },

  async findByEmployeeNo(employeeNo: string): Promise<EmployeeRow | null> {
    const [row] = await db
      .select()
      .from(employees)
      .where(eq(employees.employeeNo, employeeNo))
      .limit(1);
    return row ?? null;
  },

  async findByPhone(phone: string): Promise<EmployeeRow | null> {
    const [row] = await db.select().from(employees).where(eq(employees.phone, phone)).limit(1);
    return row ?? null;
  },

  /** 按角色找第一条（种子脚本判断是否已存在超管用） */
  async findFirstByRole(role: string): Promise<EmployeeRow | null> {
    const [row] = await db
      .select()
      .from(employees)
      .where(sql`${role} = any(${employees.roles})`)
      .limit(1);
    return row ?? null;
  },

  async insert(values: NewEmployeeRow): Promise<EmployeeRow> {
    const [row] = await db.insert(employees).values(values).returning();
    if (!row) throw new Error("创建员工失败：无返回行");
    return row;
  },

  async updateById(id: string, patch: EmployeePatch): Promise<EmployeeRow | null> {
    const [row] = await db
      .update(employees)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(employees.id, id))
      .returning();
    return row ?? null;
  },

  /** 带账号级权限例外的账号（权限配置页总览用；例外规模很小，一次取全） */
  async listWithPermissionOverrides(): Promise<EmployeeRow[]> {
    return db
      .select()
      .from(employees)
      .where(
        sql`coalesce(cardinality(${employees.permissionGrants}), 0) > 0
          or coalesce(cardinality(${employees.permissionRevokes}), 0) > 0`,
      )
      .orderBy(asc(employees.employeeNo));
  },

  async list(query: ListEmployeesQuery): Promise<{ rows: EmployeeRow[]; total: number }> {
    const conditions = [];
    if (query.keyword) {
      const kw = `%${query.keyword}%`;
      conditions.push(
        or(ilike(employees.employeeNo, kw), ilike(employees.name, kw), ilike(employees.phone, kw)),
      );
    }
    if (query.status) conditions.push(eq(employees.status, query.status));
    if (query.role) conditions.push(sql`${query.role} = any(${employees.roles})`);

    const where = conditions.length > 0 ? and(...conditions) : undefined;

    const rows = await db
      .select()
      .from(employees)
      .where(where)
      .orderBy(desc(employees.createdAt))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);

    const [totalRow] = await db.select({ total: count() }).from(employees).where(where);
    return { rows, total: totalRow?.total ?? 0 };
  },

  /**
   * 发薪名册：在职（ACTIVE 且未离职）员工 + 门店名，按门店、工号排序。
   * storeIds 由 service 的数据范围传入；空集合直接返回空，绝不退化成查全店。
   * includeUnassigned：跨店查看时带上总部无门店归属员工（与 /finance/payroll 报表同口径）；
   * 指定单店时严格只返回该店。
   */
  async listPayrollRoster(filter: PayrollRosterFilter): Promise<PayrollRosterRow[]> {
    if (filter.storeIds.length === 0) return [];
    const storeFilter = filter.includeUnassigned
      ? or(isNull(employees.storeId), inArray(employees.storeId, filter.storeIds))
      : inArray(employees.storeId, filter.storeIds);
    const conditions = [eq(employees.status, "ACTIVE"), isNull(employees.leftDate), storeFilter];
    if (filter.keyword) {
      const kw = `%${filter.keyword}%`;
      conditions.push(
        or(ilike(employees.employeeNo, kw), ilike(employees.name, kw), ilike(employees.phone, kw))!,
      );
    }
    const rows = await db
      .select({ employee: employees, storeName: stores.name })
      .from(employees)
      .leftJoin(stores, eq(employees.storeId, stores.id))
      .where(and(...conditions))
      .orderBy(sql`${employees.storeId} nulls last, ${employees.employeeNo}`);
    return rows.map((r) => ({ ...r.employee, storeName: r.storeName }));
  },
};
