import Taro from "@tarojs/taro";

import type { ScanAdapter } from "./scan";

/** 微信小程序：仅识别二维码，结果解析成桌码/门店码交给模块层处理 */
export const scanAdapter: ScanAdapter = {
  async scanQrCode() {
    const res = await Taro.scanCode({ scanType: ["qrCode"] });
    if (!res.result) {
      throw new Error("未识别到有效二维码");
    }
    return res.result;
  },
};