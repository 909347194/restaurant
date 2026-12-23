import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, type GestureResponderEvent } from "react-native";
import {
  AudioQuality,
  IOSOutputFormat,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
  type RecordingOptions,
} from "expo-audio";
import { File } from "expo-file-system";
import {
  STORE_CHAT_VOICE_MAX_BASE64,
  STORE_CHAT_VOICE_MAX_MS,
  STORE_CHAT_VOICE_MIN_MS,
  type StoreChatVoiceMessage,
} from "@restaurant/shared";
import { lightTap, voiceRecordStart } from "@/src/modules/notification/lib/feedback";
import { formatRecordingClock } from "../lib/chat-media";

export type VoiceRecorderPhase = "idle" | "holding" | "starting" | "recording" | "finishing";

export interface RecordedVoicePayload {
  audioBase64: string;
  durationMs: number;
  mimeType: StoreChatVoiceMessage["mimeType"];
}

/** 长按多久进入录音（太短误触、太长像卡住；与微信按住说话接近） */
const HOLD_DELAY_MS = 320;
/** 松手位置相对按下位置上移超过该距离视为「上滑取消」 */
const CANCEL_DRAG_PX = 72;

const VOICE_MIME_TYPE: StoreChatVoiceMessage["mimeType"] =
  Platform.OS === "web" ? "audio/webm" : "audio/mp4";
const VOICE_EXTENSION = Platform.OS === "web" ? ".webm" : ".m4a";

/**
 * 语音录制参数：16kHz 单声道 AAC / 24kbps，15 秒约 45KB，Base64 约 60KB（服务端上限 120KB）；
 * 缓存目录存放，不写业务存储；读完 Base64 后立即删除临时文件。
 */
const VOICE_RECORDING_OPTIONS: RecordingOptions = {
  extension: VOICE_EXTENSION,
  sampleRate: 16_000,
  numberOfChannels: 1,
  bitRate: 24_000,
  isMeteringEnabled: false,
  directory: "cache",
  android: {
    extension: VOICE_EXTENSION,
    sampleRate: 16_000,
    outputFormat: "mpeg4",
    audioEncoder: "aac",
  },
  ios: {
    extension: VOICE_EXTENSION,
    sampleRate: 16_000,
    outputFormat: IOSOutputFormat.MPEG4AAC,
    audioQuality: AudioQuality.LOW,
    linearPCMBitDepth: 16,
    linearPCMIsBigEndian: false,
    linearPCMIsFloat: false,
  },
  web: {
    mimeType: VOICE_MIME_TYPE,
    bitsPerSecond: 24_000,
  },
};

export interface VoicePressInOptions {
  /**
   * 进入录音前等待时长：0 = 立即开始（输入框已由 Pressable 长按 500ms 判定后调用）；
   * 默认 320ms（未做长按判定的入口作防误触延迟）。
   */
  holdDelayMs?: number;
}

interface UseVoiceRecorderOptions {
  /** 当前是否有发言权限；无权限时长按不会启动录音 */
  enabled: boolean;
  onRecorded: (payload: RecordedVoicePayload) => void;
  onError: (message: string) => void;
  /** 开始录音前回调（用于停止正在播放的语音，避免录进扬声器声音） */
  onBeforeStart?: () => void;
}

export interface VoiceRecorderController {
  phase: VoiceRecorderPhase;
  /** 当前录音时长（毫秒），用于悬浮录音条计时 */
  durationMs: number;
  /** 录音中手指是否已上滑到取消阈值（松手即取消），用于浮层切换为红色「松开取消」态 */
  willCancel: boolean;
  /**
   * 绑定到输入框遮罩长按 / 「按住 说话」按钮的 onPressIn：
   * - 输入框长按：Pressable 长按判定后调用并传 { holdDelayMs: 0 }，按下点作为上滑取消的起点；
   * - 语音模式按钮：传短防抖延迟，按下后短暂停顿再录，避免误触时立刻收音。
   */
  handlePressIn: (event?: GestureResponderEvent, options?: VoicePressInOptions) => void;
  /** 绑定 onPressMove：实时跟踪手指位置，上滑越过取消阈值时提示「松开取消」 */
  handlePressMove: (event?: GestureResponderEvent) => void;
  handlePressOut: (event?: GestureResponderEvent) => void;
  /** 切店/离开页面时强制取消并释放录音会话 */
  cancel: () => void;
}

function deleteTempFile(uri: string | null | undefined): void {
  if (!uri) return;
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // 缓存临时文件删除失败不影响业务，交给系统清理
  }
}

/**
 * 门店群「长按输入框 / 按住说话」录制控制器：
 * - 由入口先做长按/防抖判定，再调用 handlePressIn 开始录音（短按不会进入本 hook 的录制流程）；
 * - 计时到后请求麦克风权限 → 切录音音频模式 → prepare → record；授权期间松手则自动放弃；
 * - 录音中松手：向上滑动 ≥72px 取消，否则停止并读取 Base64 交给上层发送；
 * - 到 15 秒自动结束并发送；不足 700ms 丢弃并提示「说话时间太短」；
 * - 语音仅通过上层 Socket 瞬时发送，不落库、不落文件存储。
 */
export function useVoiceRecorder({
  enabled,
  onRecorded,
  onError,
  onBeforeStart,
}: UseVoiceRecorderOptions): VoiceRecorderController {
  const recorder = useAudioRecorder(VOICE_RECORDING_OPTIONS);
  const recorderState = useAudioRecorderState(recorder, 100);
  const [phase, setPhase] = useState<VoiceRecorderPhase>("idle");
  const [willCancel, setWillCancel] = useState(false);

  const callbacksRef = useRef({ onRecorded, onError, onBeforeStart, enabled });
  callbacksRef.current = { onRecorded, onError, onBeforeStart, enabled };

  const mountedRef = useRef(true);
  const phaseRef = useRef<VoiceRecorderPhase>("idle");
  const willCancelRef = useRef(false);
  const activePressRef = useRef(false);
  const pressStartYRef = useRef(0);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setPhaseBoth = useCallback((next: VoiceRecorderPhase) => {
    phaseRef.current = next;
    if (mountedRef.current) setPhase(next);
  }, []);

  const setWillCancelBoth = useCallback((next: boolean) => {
    if (willCancelRef.current === next) return;
    willCancelRef.current = next;
    if (mountedRef.current) setWillCancel(next);
  }, []);

  const clearTimers = useCallback(() => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (maxTimerRef.current) {
      clearTimeout(maxTimerRef.current);
      maxTimerRef.current = null;
    }
  }, []);

  const resetAudioMode = useCallback(() => {
    void setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(
      () => undefined,
    );
  }, []);

  const finishRecording = useCallback(
    async (cancelled: boolean) => {
      if (phaseRef.current !== "recording") return;
      setPhaseBoth("finishing");
      setWillCancelBoth(false);
      activePressRef.current = false;
      clearTimers();

      const preStatus = recorder.getStatus();
      let errorMessage: string | null = null;
      let recorded: RecordedVoicePayload | null = null;
      try {
        const preDuration = Math.max(
          preStatus.durationMillis ?? 0,
          Math.round((recorder.currentTime ?? 0) * 1000),
        );
        await recorder.stop();
        const uri = recorder.uri ?? recorder.getStatus().url ?? null;
        const postDuration = recorder.getStatus().durationMillis ?? 0;
        const durationMs = Math.min(
          STORE_CHAT_VOICE_MAX_MS,
          Math.max(preDuration, postDuration),
        );

        if (cancelled) {
          deleteTempFile(uri);
        } else if (!uri) {
          errorMessage = "录音失败，请重试";
        } else if (durationMs < STORE_CHAT_VOICE_MIN_MS) {
          deleteTempFile(uri);
          errorMessage = "说话时间太短";
        } else {
          const file = new File(uri);
          const audioBase64 = await file.base64();
          deleteTempFile(uri);
          if (!audioBase64) {
            errorMessage = "录音失败，请重试";
          } else if (audioBase64.length > STORE_CHAT_VOICE_MAX_BASE64) {
            errorMessage = "语音数据过大，请缩短后重试";
          } else {
            recorded = {
              audioBase64,
              durationMs,
              mimeType: VOICE_MIME_TYPE,
            };
          }
        }
      } catch {
        if (!cancelled) errorMessage = "录音失败，请重试";
      } finally {
        resetAudioMode();
        setPhaseBoth("idle");
      }

      if (!mountedRef.current) return;
      if (recorded) callbacksRef.current.onRecorded(recorded);
      else if (errorMessage) callbacksRef.current.onError(errorMessage);
    },
    [clearTimers, recorder, resetAudioMode, setPhaseBoth, setWillCancelBoth],
  );

  const beginRecording = useCallback(async () => {
    if (phaseRef.current !== "holding") return;
    setPhaseBoth("starting");
    callbacksRef.current.onBeforeStart?.();
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!mountedRef.current) return;
      // await 期间可能被取消（切店/松手），TS 控制流会把 ref 旧值窄化，这里显式按最新阶段判断
      if ((phaseRef.current as VoiceRecorderPhase) !== "starting") return;
      if (!permission.granted) {
        activePressRef.current = false;
        setPhaseBoth("idle");
        callbacksRef.current.onError(
          permission.canAskAgain
            ? "需要麦克风权限才能发送语音"
            : "麦克风权限已关闭，请在系统设置中开启后重试",
        );
        return;
      }
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
        shouldRouteThroughEarpiece: false,
      });
      await recorder.prepareToRecordAsync();
      if (!mountedRef.current) return;
      // 授权/准备期间用户已经松手：放弃本次录音，避免出现无人说话的语音
      if ((phaseRef.current as VoiceRecorderPhase) !== "starting" || !activePressRef.current) {
        // 可能已 prepare 成功但未开始录音，统一尝试 stop 释放录音会话（失败也无妨）
        try {
          await recorder.stop();
        } catch {
          // prepare 后未开始录音时 stop 可能抛错，忽略即可
        }
        activePressRef.current = false;
        resetAudioMode();
        setPhaseBoth("idle");
        return;
      }
      recorder.record();
      setPhaseBoth("recording");
      voiceRecordStart();
      maxTimerRef.current = setTimeout(() => {
        maxTimerRef.current = null;
        void finishRecording(false);
      }, STORE_CHAT_VOICE_MAX_MS);
    } catch {
      try {
        await recorder.stop();
      } catch {
        // 未进入录音阶段时 stop 可能失败，忽略
      }
      activePressRef.current = false;
      resetAudioMode();
      setPhaseBoth("idle");
      if (mountedRef.current) {
        callbacksRef.current.onError("录音启动失败，请检查麦克风权限后重试");
      }
    }
  }, [finishRecording, recorder, resetAudioMode, setPhaseBoth]);

  const handlePressIn = useCallback(
    (event?: GestureResponderEvent, options?: VoicePressInOptions) => {
      if (!callbacksRef.current.enabled || phaseRef.current !== "idle") return;
      activePressRef.current = true;
      pressStartYRef.current = event?.nativeEvent.pageY ?? 0;
      setWillCancelBoth(false);
      setPhaseBoth("holding");
      clearTimers();
      const delay = Math.max(0, options?.holdDelayMs ?? HOLD_DELAY_MS);
      if (delay === 0) {
        // 语音模式专属「按住 说话」按钮：按下即录，不必再等防误触延迟
        void beginRecording();
        return;
      }
      holdTimerRef.current = setTimeout(() => {
        holdTimerRef.current = null;
        void beginRecording();
      }, delay);
    },
    [beginRecording, clearTimers, setPhaseBoth, setWillCancelBoth],
  );

  const handlePressMove = useCallback(
    (event?: GestureResponderEvent) => {
      if (phaseRef.current !== "recording" || !event) return;
      const pageY = event.nativeEvent.pageY;
      if (typeof pageY !== "number") return;
      const next = pressStartYRef.current - pageY >= CANCEL_DRAG_PX;
      if (next !== willCancelRef.current) {
        setWillCancelBoth(next);
        // 越过取消阈值时给一次轻触感，提示「现在松手是取消」
        if (next) lightTap();
      }
    },
    [setWillCancelBoth],
  );

  const handlePressOut = useCallback(
    (event?: GestureResponderEvent) => {
      const current = phaseRef.current;
      if (current === "idle" || current === "finishing") return;
      if (holdTimerRef.current) {
        clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
      if (current === "holding") {
        activePressRef.current = false;
        setWillCancelBoth(false);
        setPhaseBoth("idle");
        return;
      }
      if (current === "starting") {
        // 录制尚未真正开始；beginRecording 在 await 后会检测并放弃
        activePressRef.current = false;
        return;
      }
      if (current === "recording") {
        activePressRef.current = false;
        const releaseY = event?.nativeEvent.pageY ?? pressStartYRef.current;
        const cancelled = pressStartYRef.current - releaseY >= CANCEL_DRAG_PX;
        setWillCancelBoth(false);
        void finishRecording(cancelled);
      }
    },
    [finishRecording, setPhaseBoth, setWillCancelBoth],
  );

  const cancel = useCallback(() => {
    clearTimers();
    activePressRef.current = false;
    setWillCancelBoth(false);
    const current = phaseRef.current;
    if (current === "holding") {
      setPhaseBoth("idle");
    } else if (current === "recording") {
      void finishRecording(true);
    } else if (current === "starting") {
      // beginRecording 的 await 返回后会看到 activePressRef=false 并自动清理
      setPhaseBoth("idle");
    }
  }, [clearTimers, finishRecording, setPhaseBoth, setWillCancelBoth]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimers();
      activePressRef.current = false;
      if (
        phaseRef.current === "recording" ||
        phaseRef.current === "starting" ||
        phaseRef.current === "finishing"
      ) {
        void recorder.stop().catch(() => undefined);
        void setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(
          () => undefined,
        );
      }
      phaseRef.current = "idle";
      willCancelRef.current = false;
    };
  }, [clearTimers, recorder]);

  return {
    phase,
    durationMs: phase === "recording" || phase === "finishing" ? recorderState.durationMillis : 0,
    willCancel,
    handlePressIn,
    handlePressMove,
    handlePressOut,
    cancel,
  };
}

/** 供录音悬浮条直接展示的计时文案（00:03） */
export { formatRecordingClock };