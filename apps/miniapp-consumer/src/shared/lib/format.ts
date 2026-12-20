/** 安全解码一次 URL 编码（微信普通链接二维码 scene/q 会带一层编码） */
export function decodeOnce(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 生成短 toast（Taro 原生 toast，跨端可用） */
export function toastTitle(title: string, icon: "none" | "success" = "none"): string {
  return icon === "success" ? `✓ ${title}` : title;
}