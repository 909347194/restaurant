import { useCallback, useRef, useState } from "react";
import * as ImagePicker from "expo-image-picker";
import * as MediaLibrary from "expo-media-library";
import { File } from "expo-file-system";

import { env } from "@/src/core/config/env";
import { peekAccessToken } from "@/src/core/auth/token-store";
import type { GuestChatChannel, GuestChatMessage } from "../types";
import { downloadGuestChatMediaToCache, resolveGuestChatMediaSource } from "../lib/media";

export interface GuestChatPickedImage {
  uri: string;
  width: number;
  height: number;
}

/** 保存结果（页面用 Toast 轻提示，不弹确认框） */
export interface GuestImageSaveOutcome {
  ok: boolean;
  message: string;
}

/**
 * 顾客接待图片动作：
 * - 拍照 / 从相册选择：权限在动作触发时申请，拒绝给出可读提示；
 * - 长按/预览保存到手机相册：只申请写入权限，下载完整文件（带鉴权头，如需）后写入相册，不二次压缩。
 */
export function useGuestChatImage(
  onError: (message: string) => void,
  channel: GuestChatChannel = "TABLE",
) {
  const [savingId, setSavingId] = useState<string | null>(null);
  const savingRef = useRef(false);

  const takePhoto = useCallback(async (): Promise<GuestChatPickedImage | null> => {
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
      return { uri: asset.uri, width: asset.width || 0, height: asset.height || 0 };
    } catch {
      onError("打开相机失败，请重试");
      return null;
    }
  }, [onError]);

  const pickFromLibrary = useCallback(async (): Promise<GuestChatPickedImage | null> => {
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
      return { uri: asset.uri, width: asset.width || 0, height: asset.height || 0 };
    } catch {
      onError("打开相册失败，请重试");
      return null;
    }
  }, [onError]);

  const saveImageToAlbum = useCallback(
    async (message: GuestChatMessage): Promise<GuestImageSaveOutcome | null> => {
      if (savingRef.current) return null;
      savingRef.current = true;
      setSavingId(message.id);
      let tempFile: File | null = null;
      try {
        const source = resolveGuestChatMediaSource(
          message.media,
          env.apiBaseUrl,
          peekAccessToken(),
          "full",
          channel,
        );
        if (!source) throw new Error("图片不存在或已过期");
        const permission = await MediaLibrary.requestPermissionsAsync(true, ["photo"]);
        if (!permission.granted) {
          throw new Error(
            permission.canAskAgain
              ? "需要相册权限才能保存图片"
              : "相册权限已关闭，请在系统设置中开启后重试",
          );
        }
        const local = await downloadGuestChatMediaToCache(source, message.media);
        if (/^file:\/\//i.test(source.uri)) {
          await MediaLibrary.Asset.create(local.uri);
        } else {
          tempFile = local;
          await MediaLibrary.Asset.create(local.uri);
        }
        return { ok: true, message: "图片已保存到手机相册" };
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : "保存失败，请稍后重试",
        };
      } finally {
        if (tempFile) {
          try {
            if (tempFile.exists) tempFile.delete();
          } catch {
            // 缓存文件删除失败交给系统清理
          }
        }
        savingRef.current = false;
        setSavingId(null);
      }
    },
    [channel],
  );

  return { takePhoto, pickFromLibrary, saveImageToAlbum, savingId };
}