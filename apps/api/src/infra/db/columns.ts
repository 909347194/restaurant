/**
 * PostGIS 列类型（Drizzle 0.38 还没有内置 geometry，这里用 customType 声明）。
 *
 * 约定：
 * - 只声明 DDL 类型 `geometry(Point,4326)`（WGS84 经纬度）；值不经过 Drizzle 反序列化，
 *   读写一律走 ST_* 函数（ST_SetSRID/ST_MakePoint 写入，ST_Y/ST_X/ST_Distance 读取），
 *   避免把 EWKB 十六进制当业务值传来传去；
 * - 业务表里的点都是**生成列**（见迁移 0037）：经纬度是业务字段（6 位小数、可校验、可读），
 *   location / clock_in_point 由数据库按经纬度即时算出，保证两者永远不会不一致；
 * - 空间索引建在生成列上（GIST），ST_DWithin 才能走索引。
 */
import { customType } from "drizzle-orm/pg-core";

/** WGS84 点（geometry(Point,4326)）：只做列类型与 DDL 声明 */
export const geometryPoint = customType<{ data: string; driverData: string }>({
  dataType() {
    return "geometry(Point, 4326)";
  },
  toDriver(value: string): string {
    return value;
  },
});
