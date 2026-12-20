import Taro from "@tarojs/taro";

export interface ScanAdapter {
  /** 打开扫码界面并返回原始二维码内容；用户取消时 reject */
  scanQrCode(): Promise<string>;
}

/**
 * 跨端扫码适配：Taro.scanCode 在微信/支付宝/抖音端均映射到原生扫一扫，
 * 只识别二维码，结果解析成桌码/门店码交给模块层处理。
 */
export const scanAdapter: ScanAdapter = {
  async scanQrCode() {
    const res = await Taro.scanCode({ scanType: ["qrCode"] });
    if (!res.result) {
      throw new Error("未识别到有效二维码");
    }
    return res.result;
  },
};
