import { useCallback, useEffect, useRef, useState } from "react";
import {
  createAudioPlayer,
  setAudioModeAsync,
  type AudioPlayer,
  type AudioStatus,
} from "expo-audio";
import { Directory, File, Paths } from "expo-file-system";
import type { StoreChatVoiceMessage } from "@restaurant/shared";
import { base64ToBytes, voiceFileExtension } from "../lib/chat-media";

const VOICE_CACHE_DIR = "chat-voice-cache";

/** 把内存里的语音 Base64 落到缓存文件供播放器读取（按消息 id 复用；缓存由系统/手动清理） */
async function ensureVoiceFile(message: StoreChatVoiceMessage): Promise<string> {
  const dir = new Directory(Paths.cache, VOICE_CACHE_DIR);
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  const safeId = message.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(-80) || "voice";
  const file = new File(dir, `voice-${safeId}${voiceFileExtension(message.mimeType)}`);
  if (file.exists) return file.uri;
  const bytes = base64ToBytes(message.audioBase64);
  await file.write(bytes);
  return file.uri;
}

/**
 * 门店群语音播放器（同一时间只播一条，点另一条自动切换；再次点击停止）：
 * - 语音只存在内存与本地缓存，不请求服务端历史接口；
 * - 播放结束/切换/离开页面都会释放 AudioPlayer；
 * - 录音开始前由页面调用 stop()，避免麦克风把正在播放的语音录进去。
 */
export function useVoicePlayback(onError: (message: string) => void): {
  playingId: string | null;
  toggle: (message: StoreChatVoiceMessage) => Promise<void>;
  stop: () => void;
} {
  const [playingId, setPlayingId] = useState<string | null>(null);
  const playingIdRef = useRef<string | null>(null);
  const playerRef = useRef<AudioPlayer | null>(null);
  const subscriptionRef = useRef<{ remove: () => void } | null>(null);
  const requestSeqRef = useRef(0);
  const errorRef = useRef(onError);
  errorRef.current = onError;

  const stop = useCallback(() => {
    requestSeqRef.current += 1;
    subscriptionRef.current?.remove();
    subscriptionRef.current = null;
    const player = playerRef.current;
    playerRef.current = null;
    if (player) {
      try {
        player.pause();
      } catch {
        // 已释放的播放器 pause 可能抛错，忽略
      }
      try {
        player.remove();
      } catch {
        // 已释放的播放器 remove 可能抛错，忽略
      }
    }
    if (playingIdRef.current !== null) {
      playingIdRef.current = null;
      setPlayingId(null);
    }
  }, []);

  const toggle = useCallback(
    async (message: StoreChatVoiceMessage) => {
      if (playingIdRef.current === message.id) {
        stop();
        return;
      }
      stop();
      const seq = ++requestSeqRef.current;
      playingIdRef.current = message.id;
      setPlayingId(message.id);
      try {
        await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
        const uri = await ensureVoiceFile(message);
        if (requestSeqRef.current !== seq) return;
        const player = createAudioPlayer(uri, { updateInterval: 150 });
        playerRef.current = player;
        subscriptionRef.current = player.addListener(
          "playbackStatusUpdate",
          (status: AudioStatus) => {
            if (status.didJustFinish && requestSeqRef.current === seq) {
              stop();
            }
          },
        );
        if (requestSeqRef.current !== seq) {
          stop();
          return;
        }
        player.play();
      } catch {
        if (requestSeqRef.current === seq) {
          stop();
          errorRef.current("语音播放失败，请重试");
        }
      }
    },
    [stop],
  );

  useEffect(() => stop, [stop]);

  return { playingId, toggle, stop };
}