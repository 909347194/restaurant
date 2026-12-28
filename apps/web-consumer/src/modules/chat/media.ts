import axios, { AxiosError } from 'axios'
import {
  ConsumerApiError,
  consumerErrorMessage,
  type GuestChatMediaAdapter,
} from '@restaurant/consumer-core'
import {
  GUEST_CHAT_IMAGE_MAX_BYTES,
  GUEST_CHAT_MEDIA_MIMES,
  SUCCESS_CODE,
} from '@restaurant/shared/constants'
import type { ApiResponse, GuestChatMediaUploadResult } from '@restaurant/shared'

/**
 * H5 顾客聊天图片适配器：
 * - 上传：canvas 压缩（长边 ≤1600、quality 0.82、去掉 EXIF）→ multipart 字段 `file`；
 * - 读取：带游客令牌取 blob → objectURL（`<img>` 不能带 Authorization，也不能用公开 URL）；
 * - release：revokeObjectURL，配合 consumer-core 的媒体缓存淘汰/卸载释放。
 */
const MAX_EDGE = 1600
const COMPRESS_QUALITY = 0.82
const KEEP_ORIGINAL_UNDER_BYTES = 1.5 * 1024 * 1024

/** 选图后先校验：类型白名单 + 5MB 上限 */
export function validateGuestChatImage(file: File): string | null {
  if (!(GUEST_CHAT_MEDIA_MIMES as readonly string[]).includes(file.type)) {
    return '仅支持 JPG / PNG / WebP 图片'
  }
  if (file.size > GUEST_CHAT_IMAGE_MAX_BYTES) {
    return '图片不能超过 5MB，请换一张小一点的'
  }
  return null
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片解码失败'))
    img.src = src
  })
}

/** 压缩为适合上传的图片；本来就小且是 JPEG/WebP 时直接返回原文件 */
export async function compressGuestChatImage(file: File): Promise<Blob> {
  const objectUrl = URL.createObjectURL(file)
  try {
    const img = await loadImage(objectUrl)
    const width = img.naturalWidth
    const height = img.naturalHeight
    if (!width || !height) return file
    const scale = Math.min(1, MAX_EDGE / Math.max(width, height))
    if (
      scale === 1 &&
      file.size <= KEEP_ORIGINAL_UNDER_BYTES &&
      (file.type === 'image/jpeg' || file.type === 'image/webp')
    ) {
      return file
    }
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return file
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const compressed = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', COMPRESS_QUALITY),
    )
    if (!compressed) return file
    return compressed.size < file.size ? compressed : file
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export function createH5GuestChatMediaAdapter(
  options?: { mediaPath?: string },
): GuestChatMediaAdapter {
  const mediaPath = options?.mediaPath ?? '/api/v1/consumer/chat/media'
  return {
    async upload(token, file) {
      const blob = file instanceof Blob ? file : new Blob([file as BlobPart])
      const filename = file instanceof File ? file.name : 'chat-image.jpg'
      const form = new FormData()
      form.append('file', blob, filename)
      try {
        const res = await axios.post<ApiResponse<GuestChatMediaUploadResult>>(
          mediaPath,
          form,
          { headers: { Authorization: `Bearer ${token}` }, timeout: 30_000 },
        )
        const payload = res.data
        if (payload.code !== SUCCESS_CODE) {
          throw new ConsumerApiError(
            consumerErrorMessage(payload.code, payload.message),
            payload.code,
            res.status,
          )
        }
        if (!payload.data) {
          throw new ConsumerApiError('图片上传失败，请重试', 50000, 500)
        }
        return payload.data
      } catch (err) {
        if (err instanceof ConsumerApiError) throw err
        const ax = err as AxiosError<Partial<ApiResponse<unknown>>>
        const status = ax.response?.status ?? 0
        const body = ax.response?.data
        const code = typeof body?.code === 'number' ? body.code : 50000
        throw new ConsumerApiError(
          status === 0
            ? '网络异常，请检查网络后重试'
            : consumerErrorMessage(code, body?.message),
          code,
          status,
        )
      }
    },
    async resolve(token, mediaId) {
      try {
        const res = await axios.get<Blob>(
          `${mediaPath}/${encodeURIComponent(mediaId)}`,
          {
            responseType: 'blob',
            headers: { Authorization: `Bearer ${token}` },
            timeout: 30_000,
          },
        )
        return URL.createObjectURL(res.data)
      } catch {
        throw new ConsumerApiError('图片加载失败，请稍后重试', 50000, 500)
      }
    },
    release(src) {
      if (src.startsWith('blob:')) URL.revokeObjectURL(src)
    },
  }
}