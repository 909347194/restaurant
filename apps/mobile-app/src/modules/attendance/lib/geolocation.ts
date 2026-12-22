import * as Location from "expo-location";
import { Linking } from "react-native";

/**
 * 打卡定位（expo-location 薄封装）。
 *
 * 只做三件事，且把「为什么失败」分成能引导用户自己解决的原因：
 * 1. 定位服务关着 → 让用户去系统设置打开（不是 App 权限问题，问权限没用）；
 * 2. 前台定位权限被拒 → 给一次引导 + 可跳系统设置（不再反复弹窗，系统会直接静默拒绝）；
 * 3. 定位超时 / 拿不到坐标 → 明确说"定位失败，请到开阔处重试"，不拿上次缓存坐标冒充当前定位。
 *
 * 不主动用 getLastKnownPositionAsync：缓存坐标可能是一小时前在别处留下的，
 * 拿它去糊弄围栏校验等于给员工一个「在哪都能打卡」的后门。
 */

export type PunchLocation =
  | {
      ok: true;
      punch: { latitude: number; longitude: number; accuracy: number | null };
    }
  | {
      ok: false;
      /** DENIED = 权限被拒；SERVICES_OFF = 系统定位关闭；TIMEOUT / FAILED = 拿不到坐标 */
      reason: "DENIED" | "SERVICES_OFF" | "TIMEOUT" | "FAILED";
      message: string;
    };

/** 定位单次等待上限（毫秒）：超过就当失败，让用户重试，而不是让按钮一直转圈 */
const LOCATION_TIMEOUT_MS = 12_000;

function withTimeout<T>(task: Promise<T>, timeoutMs: number): Promise<T | "TIMEOUT"> {
  return Promise.race([
    task,
    new Promise<"TIMEOUT">((resolve) => setTimeout(() => resolve("TIMEOUT"), timeoutMs)),
  ]);
}

/** 取打卡用定位（高精度；室内 GPS 漂移时 accuracy 会如实返回，由服务端留档） */
export async function getPunchLocation(): Promise<PunchLocation> {
  try {
    const servicesEnabled = await Location.hasServicesEnabledAsync();
    if (!servicesEnabled) {
      return {
        ok: false,
        reason: "SERVICES_OFF",
        message: "手机定位服务未开启，请在系统设置中打开定位后重试",
      };
    }

    const permission = await Location.requestForegroundPermissionsAsync();
    if (!permission.granted) {
      return {
        ok: false,
        reason: "DENIED",
        message: "没有定位权限，无法确认你在门店范围内；请允许定位后再打卡",
      };
    }

    const position = await withTimeout(
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      LOCATION_TIMEOUT_MS,
    );
    if (position === "TIMEOUT") {
      return {
        ok: false,
        reason: "TIMEOUT",
        message: "定位超时，请到门口或窗边开阔处重试",
      };
    }

    return {
      ok: true,
      punch: {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy:
          typeof position.coords.accuracy === "number"
            ? Math.round(position.coords.accuracy)
            : null,
      },
    };
  } catch {
    return {
      ok: false,
      reason: "FAILED",
      message: "定位失败，请检查手机定位是否可用后重试",
    };
  }
}

/** 跳系统设置（权限被拒后的唯一自助路径；iOS 只能跳本 App 设置页） */
export function openLocationSettings(): void {
  void Linking.openSettings();
}
