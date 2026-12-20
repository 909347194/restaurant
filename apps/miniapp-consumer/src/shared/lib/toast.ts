import Taro from "@tarojs/taro";

/** 统一 toast：失败/提示用 none（小程序 title 最长约 2 行），成功用 success */
export function toast(title: string, type: "info" | "success" | "error" = "info"): void {
  void Taro.showToast({
    title,
    icon: type === "success" ? "success" : "none",
    duration: 1800,
  });
}