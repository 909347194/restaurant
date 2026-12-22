<script setup lang="ts">
/**
 * 门店位置选点（MapLibre GL JS）：
 * - 两种录入方式（管理员不需要记坐标）：地图点选/拖拽标记、一键「用当前定位」；坐标只做只读回显，不给手填框；
 * - 画出 100 米打卡围栏（与后端 ATTENDANCE_GEOFENCE_RADIUS_M 一致），录入的人能直接看到覆盖范围是否合适；
 * - 底图用 EPSG:3857 栅格瓦片（Esri 街道/卫星，数据本身是 WGS84），与打卡坐标同坐标系，标记落点即真实位置；
 *   可用 VITE_MAP_TILE_URL 换成自建或天地图（CGCS2000≈WGS84）瓦片。**不要换成高德/腾讯的栅格瓦片**——
 *   它们是 GCJ-02 火星坐标，与 WGS84 有几十到几百米偏移，100 米围栏会整体错位。
 * - 坐标只写经纬度，PostGIS 的 location 列由数据库生成列算出，前端不做任何投影/空间计算。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { Map as MapLibreMap, Marker } from "maplibre-gl";
import { ATTENDANCE_GEOFENCE_RADIUS_M as GEOFENCE_RADIUS_M } from "@restaurant/shared";
import { distanceMeters, fenceGeoJson, type FenceFeature } from "../lib/geofence";
import "maplibre-gl/dist/maplibre-gl.css";

const props = withDefaults(
  defineProps<{
    /** 其他门店（用来提示「与某店重复落点」），只用到名称与坐标 */
    peers?: { name: string; latitude: number | null; longitude: number | null }[];
  }>(),
  { peers: () => [] },
);

const lat = defineModel<number | null>("lat", { default: null });
const lng = defineModel<number | null>("lng", { default: null });

type BaseLayer = "street" | "satellite";
const baseLayer = ref<BaseLayer>("street");

const mapEl = ref<HTMLDivElement | null>(null);
const mapReady = ref(false);
const mapError = ref("");
const locating = ref(false);
const locateError = ref("");

let map: MapLibreMap | null = null;
let marker: Marker | null = null;
let resizeObserver: ResizeObserver | null = null;

/** 落点即 6 位小数（约 0.1 米），只读回显给管理员核对 */
function applyCoords(nextLat: number, nextLng: number): void {
  lat.value = Number(nextLat.toFixed(6));
  lng.value = Number(nextLng.toFixed(6));
}

function clearCoords(): void {
  lat.value = null;
  lng.value = null;
  marker?.remove();
  marker = null;
  updateFence();
}

const hasCoords = computed(() => lat.value !== null && lng.value !== null);
const coordinateText = computed(() =>
  hasCoords.value
    ? `${(lat.value as number).toFixed(6)}, ${(lng.value as number).toFixed(6)}`
    : "未选点",
);

const nearestPeer = computed(() => {
  if (lat.value === null || lng.value === null) return null;
  const here = { latitude: lat.value, longitude: lng.value };
  let best: { name: string; distance: number } | null = null;
  for (const peer of props.peers) {
    if (peer.latitude === null || peer.longitude === null) continue;
    const distance = distanceMeters(here, { latitude: peer.latitude, longitude: peer.longitude });
    if (!best || distance < best.distance) best = { name: peer.name, distance };
  }
  return best;
});

type FenceData = FenceFeature | { type: "FeatureCollection"; features: FenceFeature[] };

interface GeofenceSource {
  setData: (data: FenceData) => void;
}

/** 有坐标就把 100 米围栏圆画在地图上，没坐标就清空（围栏不影响能否保存，只做可视化） */
function updateFence(): void {
  if (!map || !mapReady.value) return;
  const source = map.getSource("geofence") as unknown as GeofenceSource | undefined;
  if (lat.value === null || lng.value === null) {
    source?.setData({ type: "FeatureCollection", features: [] });
    return;
  }
  source?.setData(fenceGeoJson(lat.value, lng.value));
}

function syncMarker(): void {
  if (!map || !mapReady.value) return;
  if (lat.value === null || lng.value === null) {
    marker?.remove();
    marker = null;
    updateFence();
    return;
  }
  const position: [number, number] = [lng.value, lat.value];
  if (marker) {
    marker.setLngLat(position);
  } else {
    const maplibre = markerModule;
    if (!maplibre) return;
    marker = new maplibre.Marker({ draggable: true, color: "#16a34a" })
      .setLngLat(position)
      .addTo(map);
    marker.on("dragend", () => {
      const next = marker?.getLngLat();
      if (next) applyCoords(next.lat, next.lng);
    });
  }
  updateFence();
}

function focusOn(nextLat: number, nextLng: number): void {
  if (!map) return;
  map.easeTo({ center: [nextLng, nextLat], zoom: Math.max(map.getZoom(), 16), duration: 500 });
}

async function useCurrentLocation(): Promise<void> {
  if (locating.value) return;
  locateError.value = "";
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    locateError.value = "当前浏览器不支持定位，请在地图上点选门店位置";
    return;
  }
  locating.value = true;
  try {
    const position = await new Promise<GeolocationPosition>((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 0,
      });
    });
    const nextLat = position.coords.latitude;
    const nextLng = position.coords.longitude;
    const accuracy = Math.round(position.coords.accuracy ?? 0);
    applyCoords(nextLat, nextLng);
    focusOn(nextLat, nextLng);
    if (accuracy > GEOFENCE_RADIUS_M) {
      locateError.value = `浏览器定位精度约 ${accuracy} 米（超过 100 米围栏），请在地图上核对后微调标记`;
    }
  } catch (err) {
    const code = (err as GeolocationPositionError | undefined)?.code;
    locateError.value =
      code === 1
        ? "浏览器拒绝了定位权限；请在地址栏站点设置里允许定位，或改用地图点选"
        : "定位失败（可能未开启系统定位或超时），请在地图上点选门店位置";
  } finally {
    locating.value = false;
  }
}

// maplibre 体积较大，动态加载，避免拖慢管理端首屏
let markerModule: typeof import("maplibre-gl") | null = null;

onMounted(async () => {
  if (!mapEl.value) return;
  try {
    const maplibre = await import("maplibre-gl");
    markerModule = maplibre;
    const tileUrl = ((import.meta.env.VITE_MAP_TILE_URL as string | undefined) ?? "").trim();
    const hasCoordsNow = lat.value !== null && lng.value !== null;
    map = new maplibre.Map({
      container: mapEl.value,
      style: {
        version: 8,
        sources: {
          street: {
            type: "raster",
            tiles: [
              tileUrl ||
                "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
            ],
            tileSize: 256,
            attribution: "© Esri",
          },
          satellite: {
            type: "raster",
            tiles: [
              "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
            ],
            tileSize: 256,
            attribution: "© Esri, Maxar",
          },
        },
        layers: [
          { id: "street", type: "raster", source: "street" },
          { id: "satellite", type: "raster", source: "satellite", layout: { visibility: "none" } },
        ],
      },
      center: hasCoordsNow ? [lng.value as number, lat.value as number] : [114.3055, 30.5928],
      zoom: hasCoordsNow ? 16 : 11,
      attributionControl: { compact: true },
    });
    map.addControl(new maplibre.NavigationControl({ showCompass: false }), "top-right");
    map.on("load", () => {
      if (!map) return;
      map.addSource("geofence", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "geofence-fill",
        type: "fill",
        source: "geofence",
        paint: { "fill-color": "#16a34a", "fill-opacity": 0.12 },
      });
      map.addLayer({
        id: "geofence-line",
        type: "line",
        source: "geofence",
        paint: { "line-color": "#16a34a", "line-width": 1.5 },
      });
      mapReady.value = true;
      syncMarker();
    });
    map.on("click", (event) => {
      applyCoords(event.lngLat.lat, event.lngLat.lng);
    });
    map.on("error", () => {
      // 瓦片拉不到时不影响手填，仅提示底图可能空白
      if (!mapError.value)
        mapError.value = "底图瓦片加载失败（网络或瓦片服务不可用），可稍后重试或改用「用当前定位」";
    });
    resizeObserver = new ResizeObserver(() => map?.resize());
    resizeObserver.observe(mapEl.value);
  } catch {
    mapError.value = "地图组件加载失败，可刷新重试或改用「用当前定位」";
  }
});

watch(baseLayer, (layer) => {
  if (!map || !mapReady.value) return;
  map.setLayoutProperty("street", "visibility", layer === "street" ? "visible" : "none");
  map.setLayoutProperty("satellite", "visibility", layer === "satellite" ? "visible" : "none");
});

watch([lat, lng], () => syncMarker());

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
  marker?.remove();
  marker = null;
  map?.remove();
  map = null;
});
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex items-center justify-between">
      <span class="text-xs font-medium text-muted-foreground">门店位置（WGS84 经纬度）</span>
      <div class="flex items-center gap-2">
        <div class="flex overflow-hidden rounded-md border">
          <button
            type="button"
            class="h-7 px-2 text-[11px]"
            :class="
              baseLayer === 'street' ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'
            "
            @click="baseLayer = 'street'"
          >
            街道
          </button>
          <button
            type="button"
            class="h-7 px-2 text-[11px]"
            :class="
              baseLayer === 'satellite' ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'
            "
            @click="baseLayer = 'satellite'"
          >
            卫星
          </button>
        </div>
        <button
          type="button"
          class="h-7 rounded-md border px-2 text-[11px] hover:bg-muted disabled:opacity-50"
          :disabled="locating"
          @click="useCurrentLocation"
        >
          {{ locating ? "定位中…" : "用当前定位" }}
        </button>
        <button
          v-if="hasCoords"
          type="button"
          class="h-7 rounded-md border px-2 text-[11px] text-muted-foreground hover:bg-muted"
          @click="clearCoords"
        >
          清除位置
        </button>
      </div>
    </div>

    <div ref="mapEl" class="h-56 w-full overflow-hidden rounded-lg border bg-muted" />

    <div class="flex items-center justify-between rounded-md border bg-muted/40 px-3 py-2 text-xs">
      <span class="text-muted-foreground">已选坐标（WGS84）</span>
      <span :class="hasCoords ? 'font-mono text-foreground' : 'text-muted-foreground'">{{
        coordinateText
      }}</span>
    </div>

    <p class="text-[11px] leading-4 text-muted-foreground">
      在地图上点一下或拖动绿色标记即可选点；圆内为
      {{ GEOFENCE_RADIUS_M }} 米打卡围栏（员工在此范围内可签到/签退）。
      最省事的做法：管理员站在门店里点「用当前定位」，再把标记微调到店门口。
    </p>
    <p v-if="!hasCoords" class="text-[11px] leading-4 text-amber-600">
      未设置坐标：该门店无法做围栏校验，员工在此打卡会记为「未做距离校验」。
    </p>
    <p
      v-else-if="nearestPeer && nearestPeer.distance < GEOFENCE_RADIUS_M"
      class="text-[11px] leading-4 text-amber-600"
    >
      距「{{ nearestPeer.name }}」约
      {{ Math.round(nearestPeer.distance) }} 米：两店围栏会重叠，请确认不是重复落点。
    </p>
    <p v-if="locateError" class="text-[11px] leading-4 text-destructive">{{ locateError }}</p>
    <p v-if="mapError" class="text-[11px] leading-4 text-muted-foreground">{{ mapError }}</p>
  </div>
</template>
