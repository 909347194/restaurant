/**
 * employee-group 数据访问：读门店分组与成员、读本店在职员工 id、事务内整店整体替换。
 *
 * 成员关系一律按「分组 + 成员」两张表存储（不把员工 id 存在数组列里）：
 * 员工硬删走外键 CASCADE，组内顺序有独立 sort_order，将来「某员工属于哪些名单」可反查。
 */
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import { employees } from "../employee/employee.table.js";
import { employeeGroupMembers, employeeGroups } from "./employee-group.table.js";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface EmployeeGroupRecord {
  id: string;
  name: string;
  /** 成员顺序与排班页员工顺序一致（写入时的提交顺序） */
  employeeIds: string[];
}

export interface EmployeeGroupWrite {
  name: string;
  employeeIds: readonly string[];
}

export const employeeGroupRepo = {
  /** 门店全部分组（原始成员关系，含已离职员工；是否过滤离职由 service 决定，避免仓储层带业务判断） */
  async listByStore(storeId: string): Promise<EmployeeGroupRecord[]> {
    const groups = await db
      .select({ id: employeeGroups.id, name: employeeGroups.name })
      .from(employeeGroups)
      .where(eq(employeeGroups.storeId, storeId))
      .orderBy(asc(employeeGroups.sortOrder), asc(employeeGroups.createdAt));
    if (groups.length === 0) return [];

    const members = await db
      .select({
        groupId: employeeGroupMembers.groupId,
        employeeId: employeeGroupMembers.employeeId,
      })
      .from(employeeGroupMembers)
      .where(
        inArray(
          employeeGroupMembers.groupId,
          groups.map((group) => group.id),
        ),
      )
      .orderBy(asc(employeeGroupMembers.sortOrder), asc(employeeGroupMembers.employeeId));

    return groups.map((group) => ({
      id: group.id,
      name: group.name,
      employeeIds: members
        .filter((member) => member.groupId === group.id)
        .map((member) => member.employeeId),
    }));
  },

  /**
   * 本店在职员工 id：挂具体门店（store_id）或挂门店组织节点（org_unit_id）均算本店员工。
   * 与排班「只能给本店在职员工排班」同口径（scheduleRepo.listActiveRoster），只取 id 以省流量。
   */
  async listActiveRosterIds(storeId: string, storeOrgUnitId: string): Promise<Set<string>> {
    const rows = await db
      .select({ id: employees.id })
      .from(employees)
      .where(
        and(
          eq(employees.status, "ACTIVE"),
          or(eq(employees.storeId, storeId), eq(employees.orgUnitId, storeOrgUnitId)),
        ),
      );
    return new Set(rows.map((row) => row.id));
  },

  /**
   * 事务内整店整体替换：先清空该门店全部分组（成员行随外键级联删除），再按提交顺序写入。
   * 返回落库后的分组（新 id、成员与提交一致）。调用方负责开事务。
   */
  async replaceStoreGroupsInTx(
    tx: DbTx,
    storeId: string,
    groups: readonly EmployeeGroupWrite[],
    operatorId: string,
  ): Promise<EmployeeGroupRecord[]> {
    // 整体替换是「删全店 + 重建」：两个管理者同时保存时，后一个的事务看不到前一个刚插入的行，
    // 会撞 (store_id, name) 唯一键（500）或互相覆盖。事务级咨询锁把同一门店的保存串行化，
    // 提交后自动释放，不影响其他门店并发。
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${storeId}))`);
    await tx.delete(employeeGroups).where(eq(employeeGroups.storeId, storeId));
    if (groups.length === 0) return [];

    const inserted = await tx
      .insert(employeeGroups)
      .values(
        groups.map((group, index) => ({
          storeId,
          name: group.name,
          sortOrder: index,
          createdBy: operatorId,
        })),
      )
      .returning({
        id: employeeGroups.id,
        name: employeeGroups.name,
        sortOrder: employeeGroups.sortOrder,
      });
    // RETURNING 的行序不保证与 VALUES 一致：按 sort_order 还原成提交顺序后再取回成员
    const ordered = [...inserted].sort((a, b) => a.sortOrder - b.sortOrder);

    const memberRows = ordered.flatMap((row, groupIndex) =>
      groups[groupIndex]!.employeeIds.map((employeeId, memberIndex) => ({
        groupId: row.id,
        employeeId,
        sortOrder: memberIndex,
      })),
    );
    if (memberRows.length > 0) {
      await tx.insert(employeeGroupMembers).values(memberRows);
    }

    return ordered.map((row, groupIndex) => ({
      id: row.id,
      name: row.name,
      employeeIds: [...groups[groupIndex]!.employeeIds],
    }));
  },
};
