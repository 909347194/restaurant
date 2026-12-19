import type { TableQrCode } from '@restaurant/shared'
import { http } from '@/api/http'

/**
 * 桌码（D11 扫码开台的签名桌码）：
 * 二维码内容 = storeId + tableId + HMAC 签名（服务端签发，客户端不自算）。
 * 打印/贴桌后顾客扫码即进入扫码开台流程；密钥轮换后旧码失效，重新发码即可。
 */
export const tableQrApi = {
  issue: (storeId: string, tableId: string) =>
    http.get<TableQrCode>(`/table-sessions/qr/${storeId}/tables/${tableId}`),
}
