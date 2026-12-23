import { useCallback, useRef, useState } from "react";
import * as ImagePicker from "expo-image-picker";
import * as MediaLibrary from "expo-media-library";
import { Directory, File, Paths } from "expo-file-system";
import { env } from "@/src/core/config/env";
import type { StoreChatMessage } from "@restaurant/shared";
import { isImageMessage, resolveChatMediaUrl } from "../lib/chat-media";

export interface CapturedPhoto {
  uri: string;
  width: number;
  height: number;
}

/** 保存结果（页面用 Toast 轻提示，不弹确认框） */
export interface ImageSaveOutcome {
  ok: boolean;
  message: string;
}

/**
 * 相机权限 → 系统相机拍照（原生权限弹窗由系统处理）：
 * - 只请求相机权限，不请求相册读取权限（相册访问只在「保存到手机相册」时申请写入权限）；
 * - 用户取消返回 null；拒绝授权给出可读提示（永久拒绝引导去系统设置）；
 * - 拍照结果返回本地缓存 URI 与原始宽高，页面先展示预览再发送。
 */
export function useChatCamera(onError: (message: string) => void): () => Promise<CapturedPhoto | null> {
  return useCallback(async () => {
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        onError(
          permission.canAskAgain
            ? "需要相机权限才能拍照发送图片"
            : "相机权限已关闭，请在系统设置中开启后重试",
        );
        return null;
      }
      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ["images"],
        allowsEditing: false,
        quality: 1,
        exif: false,
      });
      if (result.canceled) return null;
      const asset = result.assets?.[0];
      if (!asset?.uri) return null;
      return {
        uri: asset.uri,
        width: asset.width || 0,
        height: asset.height || 0,
      };
    } catch {
      onError("打开相机失败，请重试");
      return null;
    }
  }, [onError]);
}

/**
 * 相册读取权限 → 系统相册选图（与顾客接待一致；仅选一张，选完进入预览再发送）：
 * - 选图结果与拍照结果同结构，后续同样走客户端压缩上传 + 原图后台补传；
 * - 用户取消返回 null；拒绝授权给出可读提示。
 */
export function useChatLibrary(
  onError: (message: string) => void,
): () => Promise<CapturedPhoto | null> {
  return useCallback(async () => {
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        onError(
          permission.canAskAgain
            ? "需要相册权限才能选择图片"
            : "相册权限已关闭，请在系统设置中开启后重试",
        );
        return null;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsEditing: false,
        allowsMultipleSelection: false,
        quality: 1,
        exif: false,
      });
      if (result.canceled) return null;
      const asset = result.assets?.[0];
      if (!asset?.uri) return null;
      return {
        uri: asset.uri,
        width: asset.width || 0,
        height: asset.height || 0,
      };
    } catch {
      onError("打开相册失败，请重试");
      return null;
    }
  }, [onError]);
}

/**
 * 把图片保存到手机相册：
 * - 优先使用 originalUrl 原图（发送端本机原文件 / 服务端原图 `<uuid>-orig.<ext>`）；
 * - 原图尚未后台上传完成或上传失败时，回退到 imageUrl 压缩图，保证一定能保存；
 * - 本地图片直接保存；服务端图片先下载到缓存再写入相册，随后清理临时文件（保存的是下载到的完整文件，不二次压缩）。
 */
async function saveMessageImageToAlbum(
  message: StoreChatMessage,
): Promise<"original" | "compressed"> {
  const sourceUrl = message.originalUrl || message.imageUrl;
  if (!isImageMessage(message) || !sourceUrl) {
    throw new Error("图片不存在或已过期");
  }
  const savedOriginal = Boolean(message.originalUrl);
  // 先申请写入相册权限（writeOnly=true，不读取用户相册内容），拒绝时不做无谓下载
  const permission = await MediaLibrary.requestPermissionsAsync(true, ["photo"]);
  if (!permission.granted) {
    throw new Error(
      permission.canAskAgain
        ? "需要相册权限才能保存图片"
        : "相册权限已关闭，请在系统设置中开启后重试",
    );
  }

  let localUri: string;
  let tempFile: File | null = null;
  try {
    if (/^file:\/\//i.test(sourceUrl)) {
      localUri = sourceUrl;
    } else {
      const remoteUrl = resolveChatMediaUrl(sourceUrl, env.apiBaseUrl);
      if (!remoteUrl) throw new Error("图片地址无效");
      const dir = new Directory(Paths.cache, "chat-image-download");
      if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
      const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      // 保留原图格式后缀（jpg/png/webp），避免把 PNG/WebP 字节存成 .jpg 导致相册识别失败
      const ext =
        /\.(jpe?g|png|webp)(?:\?.*)?$/i.exec(sourceUrl)?.[1]?.toLowerCase().replace("jpeg", "jpg") ??
        "jpg";
      tempFile = new File(dir, `chat-save-${suffix}.${ext}`);
      await File.downloadFileAsync(remoteUrl, tempFile, { idempotent: true });
      localUri = tempFile.uri;
    }
    await MediaLibrary.Asset.create(localUri);
    return savedOriginal ? "original" : "compressed";
  } finally {
    if (tempFile) {
      try {
        if (tempFile.exists) tempFile.delete();
      } catch {
        // 缓存文件删除失败交给系统清理
      }
    }
  }
}

export interface ChatImageActions {
  /** 拍照（含权限申请）；取消/拒绝返回 null */
  takePhoto: () => Promise<CapturedPhoto | null>;
  /** 从相册选一张（含权限申请）；取消/拒绝返回 null */
  pickFromLibrary: () => Promise<CapturedPhoto | null>;
  /** 保存到手机相册：申请写入权限 → 下载（如需）→ 写入相册；返回提示结果（并发重复点击返回 null） */
  saveImageToAlbum: (message: StoreChatMessage) => Promise<ImageSaveOutcome | null>;
  savingImageId: string | null;
}

export function useChatImageActions(onError: (message: string) => void): ChatImageActions {
  const takePhoto = useChatCamera(onError);
  const pickFromLibrary = useChatLibrary(onError);
  const [savingImageId, setSavingImageId] = useState<string | null>(null);
  const savingRef = useRef(false);

  const saveImageToAlbum = useCallback(
    async (message: StoreChatMessage): Promise<ImageSaveOutcome | null> => {
      if (savingRef.current) return null;
      savingRef.current = true;
      setSavingImageId(message.id);
      try {
        const saved = await saveMessageImageToAlbum(message);
        return {
          ok: true,
          message: saved === "original" ? "原图已保存到手机相册" : "图片已保存到手机相册",
        };
      } catch (err) {
        return {
          ok: false,
          message: err instanceof Error ? err.message : "保存失败，请稍后重试",
        };
      } finally {
        savingRef.current = false;
        setSavingImageId(null);
      }
    },
    [],
  );

  return { takePhoto, pickFromLibrary, saveImageToAlbum, savingImageId };
}