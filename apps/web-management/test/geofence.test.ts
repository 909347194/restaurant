/**
 * 门店位置几何工具单测（modules/store/lib/geofence.ts）。
 *
 * 背景：管理端「组织与门店」的门店位置由管理员在地图上点选，前端画出的 100 米围栏必须与后端
 * PostGIS 判定（ST_DWithin(..., 100) 走 geography，单位米）在数量级上一致，否则管理员看到的覆盖范围
 * 与实际能打卡的范围对不上。这里锁定两件事：
 * 1) 围栏圆上每个顶点到圆心的球面距离都等于围栏半径（误差 < 1 米）；
 * 2) distanceMeters 与已知真实距离相符（武汉两点约 1.1 公里量级）。
 */
import { describe, expect, it } from "vitest";
import { ATTENDANCE_GEOFENCE_RADIUS_M } from "@restaurant/shared";
import { distanceMeters, fenceGeoJson } from "@/modules/store/lib/geofence";

describe("门店围栏几何", () => {
  it("围栏圆每个顶点到圆心的距离等于围栏半径", () => {
    const center = { latitude: 30.5928, longitude: 114.3055 };
    const fence = fenceGeoJson(center.latitude, center.longitude);
    const ring = fence.geometry.coordinates[0];
    expect(ring.length).toBe(65); // 64 段 + 闭合点
    for (const [lng, lat] of ring) {
      const distance = distanceMeters(center, { latitude: lat, longitude: lng });
      expect(Math.abs(distance - ATTENDANCE_GEOFENCE_RADIUS_M)).toBeLessThan(1);
    }
  });

  it("GeoJSON 坐标顺序是 [经度, 纬度]", () => {
    const fence = fenceGeoJson(30.5928, 114.3055);
    const [firstLng, firstLat] = fence.geometry.coordinates[0][0];
    expect(firstLng).toBeGreaterThan(100); // 武汉经度 ≈ 114
    expect(firstLat).toBeGreaterThan(29); // 武汉纬度 ≈ 30.6
  });

  it("球面距离与已知量级相符，且同点为 0", () => {
    const wuhan = { latitude: 30.5928, longitude: 114.3055 };
    expect(distanceMeters(wuhan, wuhan)).toBe(0);
    // 纬度 1 分 ≈ 1852 米
    const oneMinuteNorth = { latitude: wuhan.latitude + 1 / 60, longitude: wuhan.longitude };
    const distance = distanceMeters(wuhan, oneMinuteNorth);
    expect(distance).toBeGreaterThan(1840);
    expect(distance).toBeLessThan(1865);
  });

  it("围栏半径可覆盖到 100 米、覆盖不到 200 米（避免误把 100 米画成 1 公里）", () => {
    const center = { latitude: 30.5928, longitude: 114.3055 };
    const fence = fenceGeoJson(center.latitude, center.longitude);
    const lats = fence.geometry.coordinates[0].map(([, lat]) => lat);
    const maxOffset = Math.max(...lats.map((lat) => Math.abs(lat - center.latitude)));
    // 30.6°N 上 1 度纬度 ≈ 111.2 km → 100 米 ≈ 0.0009 度
    expect(maxOffset).toBeGreaterThan(0.0008);
    expect(maxOffset).toBeLessThan(0.001);
  });
});
