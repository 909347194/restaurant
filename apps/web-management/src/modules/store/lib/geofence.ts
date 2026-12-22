/**
 * 门店位置相关的纯几何工具（管理端「组织与门店」的位置选点用）：
 * - fenceGeoJson：按 WGS84 经纬度生成打卡围栏圆（GeoJSON Polygon），只用于地图展示；
 * - distanceMeters：两个 WGS84 坐标的球面距离（米），只用于「是否与已有门店重复落点」的提示。
 *
 * 注意：这两个函数都不参与打卡判定。真正的围栏判定在后端，由 PostGIS 的
 * ST_DWithin(location::geography, ...) 完成，单位就是米，前端算什么都不影响结果。
 */
import { ATTENDANCE_GEOFENCE_RADIUS_M } from "@restaurant/shared";

/** 只用到的最小 GeoJSON 结构（不额外引入 @types/geojson） */
export interface FenceFeature {
  type: "Feature";
  properties: Record<string, unknown>;
  geometry: { type: "Polygon"; coordinates: number[][][] };
}

const EARTH_RADIUS_M = 6371008.8;
const toRad = (deg: number) => (deg * Math.PI) / 180;

export function distanceMeters(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function fenceGeoJson(
  centerLat: number,
  centerLng: number,
  radiusM: number = ATTENDANCE_GEOFENCE_RADIUS_M,
): FenceFeature {
  const steps = 64;
  const coords: number[][] = [];
  const latRad = toRad(centerLat);
  const lngRad = toRad(centerLng);
  const angular = radiusM / EARTH_RADIUS_M;
  for (let i = 0; i <= steps; i += 1) {
    const bearing = (i / steps) * 2 * Math.PI;
    const pointLat = Math.asin(
      Math.sin(latRad) * Math.cos(angular) +
        Math.cos(latRad) * Math.sin(angular) * Math.cos(bearing),
    );
    const pointLng =
      lngRad +
      Math.atan2(
        Math.sin(bearing) * Math.sin(angular) * Math.cos(latRad),
        Math.cos(angular) - Math.sin(latRad) * Math.sin(pointLat),
      );
    // GeoJSON 坐标顺序是 [经度, 纬度]
    coords.push([(pointLng * 180) / Math.PI, (pointLat * 180) / Math.PI]);
  }
  return {
    type: "Feature",
    properties: { radiusM },
    geometry: { type: "Polygon", coordinates: [coords] },
  };
}
