/**
 * 打印机 profile 与地址解析（纯函数，可单测）。
 * 中文热敏机统一覆盖为 GB18030 编码（retail-print-kit 默认 cp437 会乱码，装机实测项）。
 */
import {
  genericEscPos,
  genericEscPos58,
  profileById,
  profiles,
  type Profile,
} from "retail-print-kit";
import { DEFAULT_PRINT_ENCODING, type PrinterTransport } from "@ipc/print-options";

export interface ProfileOptions {
  profileId?: string;
  paperWidth: 58 | 80;
  encoding?: string;
}

/** 解析机型 profile：未知 id 回退通用 ESC/POS，纸宽不一致时换对应纸宽 profile，编码默认 GB18030 */
export function resolveProfile(options: ProfileOptions): Profile {
  const requested = options.profileId ? profiles[options.profileId] : undefined;
  const base = requested ?? (options.paperWidth === 58 ? genericEscPos58 : genericEscPos);
  const widthBase =
    base.paper === options.paperWidth
      ? base
      : options.paperWidth === 58
        ? genericEscPos58
        : genericEscPos;
  const profile = widthBase ?? base;
  return {
    ...profile,
    encoding: options.encoding?.trim() || DEFAULT_PRINT_ENCODING,
    // 编码与代码页必须配套：由 GB18030 编码器负责字节，不再让打印机切到 CP437 等页
    codepage: null,
  };
}

/** 网口地址：`192.168.1.50` 或 `192.168.1.50:9100` */
export function parseNetworkAddress(address: string): { host: string; port: number } | null {
  const trimmed = address.trim();
  if (!trimmed) return null;
  const match = /^([a-zA-Z0-9.-]+)(?::(\d{1,5}))?$/.exec(trimmed);
  if (!match?.[1]) return null;
  const port = match[2] ? Number(match[2]) : 9100;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host: match[1], port };
}

/** USB 地址：`04b8:0202`（十六进制 vendorId:productId）或仅 vendorId；空=首台 USB 打印机 */
export function parseUsbAddress(address: string): { vendorId?: number; productId?: number } {
  const trimmed = address.trim();
  if (!trimmed) return {};
  const [vendorRaw, productRaw] = trimmed.split(":");
  const parseHex = (value?: string): number | undefined => {
    if (!value) return undefined;
    const parsed = Number.parseInt(value.replace(/^0x/i, ""), 16);
    return Number.isFinite(parsed) ? parsed : undefined;
  };
  const vendorId = parseHex(vendorRaw);
  const productId = parseHex(productRaw);
  return {
    ...(vendorId !== undefined ? { vendorId } : {}),
    ...(productId !== undefined ? { productId } : {}),
  };
}

/** 地址是否足以建立连接：网口/串口必填，USB 可留空自动选首台 */
export function isAddressValid(transport: PrinterTransport, address: string): boolean {
  if (transport === "USB") return true;
  if (transport === "NETWORK") return parseNetworkAddress(address) !== null;
  return address.trim().length > 0;
}

export { profileById };
