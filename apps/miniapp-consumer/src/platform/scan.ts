export interface ScanAdapter {
  /** 打开扫码界面并返回原始二维码内容；用户取消时 reject */
  scanQrCode(): Promise<string>;
}

/** 非 weapp 端的兜底：后续支付宝/抖音各自提供实现 */
export const scanAdapter: ScanAdapter = {
  scanQrCode() {
    return Promise.reject(new Error("当前端暂未接入扫码"));
  },
};