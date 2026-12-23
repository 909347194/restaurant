import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Keyboard,
  Pressable,
  ScrollView,
  TextInput,
  View,
  type GestureResponderEvent,
} from "react-native";
import { Camera, Images, Keyboard as KeyboardIcon, Mic, Plus } from "lucide-react-native";
import type { LucideIcon } from "lucide-react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import type { VoiceRecorderPhase } from "../hooks/use-voice-recorder";

/**
 * 微信式聊天输入栏（同事群 / 顾客接待共用）：
 * - 左侧语音切换（仅同事群提供 voice）：文字模式点麦克风切到「按住 说话」，键盘自动收起；
 *   语音模式点键盘切回文字并自动聚焦输入框弹出键盘；
 * - 中间输入框：未聚焦时由透明遮罩接管点击——短按聚焦弹键盘；长按 500ms 进入录音且不聚焦。
 *   长按判定交给 Pressable 原生 onLongPress（超时未松手才触发，触发后不再触发 onPress），
 *   并用 onPressMove 做 14px 位移容错，避免 iOS 上轻点/轻微滑动被误判成长按录音；
 * - 右侧：有文字时显示「发送」，为空时显示「＋」；点「＋」收起键盘并展开底部功能面板（照片 / 拍摄），
 *   与微信一致（先收起键盘再出面板，两者不同时出现）；
 * - 快捷短语横滑胶囊保留在输入行上方，一点即发。
 */
/** 输入框长按进入语音的时长：取系统长按标准 500ms，明显长于轻点时长，降低误触 */
const INPUT_VOICE_LONG_PRESS_MS = 500;
/** 长按判定前的位移容错：超过该距离视为滑动/拖拽，不触发录音也不聚焦输入框 */
const HOLD_MOVE_TOLERANCE_PX = 14;
/** 语音模式「按住 说话」的启动防抖：按下后短暂停顿再录，避免误触旁边键盘切换键时立刻收音 */
const VOICE_BUTTON_HOLD_DELAY_MS = 120;

export interface ChatComposerVoice {
  phase: VoiceRecorderPhase;
  /** 录音中手指是否已上滑越过取消阈值（决定悬浮浮层与按钮的「松开取消」红色态） */
  willCancel?: boolean;
  onPressIn: (event?: GestureResponderEvent, options?: { holdDelayMs?: number }) => void;
  onPressMove?: (event?: GestureResponderEvent) => void;
  onPressOut: (event?: GestureResponderEvent) => void;
}

export interface ChatComposerProps {
  value: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  /** 草稿可发送（非空且当前可发言）；为 false 时右侧显示「＋」 */
  canSend: boolean;
  editable: boolean;
  placeholder: string;
  maxLength: number;
  inputAccessibilityLabel: string;
  inputAccessibilityHint?: string;
  inputRef?: RefObject<ComponentRef<typeof TextInput> | null>;
  /** 底部留白（给底部 TabBar / 系统安全区让位） */
  paddingBottom: number;
  errorText?: string | null;
  /** 快捷短语（横滑胶囊）；不传或空数组不渲染 */
  quickPhrases?: readonly string[];
  quickPhraseA11yPrefix?: string;
  quickPhrasesDisabled?: boolean;
  onQuickPhrase?: (phrase: string) => void;
  /** 输入行上方自定义区域（如顾客接待的引用回复条） */
  topSlot?: ReactNode;
  onPickLibrary: () => void;
  onTakePhoto: () => void;
  voice?: ChatComposerVoice;
}

function PlusPanelItem({
  icon,
  label,
  accessibilityLabel,
  onPress,
}: {
  icon: LucideIcon;
  label: string;
  accessibilityLabel: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      className="w-1/4 items-center gap-1.5 py-1.5 active:opacity-70"
    >
      <View className="bg-muted h-14 w-14 items-center justify-center rounded-2xl">
        <Icon as={icon} size={24} className="text-foreground" />
      </View>
      <Text className="text-muted-foreground text-[12px]">{label}</Text>
    </Pressable>
  );
}

const QUICK_SCROLL_CONTENT_STYLE = { gap: 8, paddingBottom: 8, paddingHorizontal: 2 } as const;

export function ChatComposer({
  value,
  onChangeText,
  onSend,
  canSend,
  editable,
  placeholder,
  maxLength,
  inputAccessibilityLabel,
  inputAccessibilityHint,
  inputRef,
  paddingBottom,
  errorText = null,
  quickPhrases,
  quickPhraseA11yPrefix = "快捷发送",
  quickPhrasesDisabled = false,
  onQuickPhrase,
  topSlot,
  onPickLibrary,
  onTakePhoto,
  voice,
}: ChatComposerProps) {
  const innerRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const resolvedRef = inputRef ?? innerRef;
  const [mode, setMode] = useState<"text" | "voice">("text");
  const [plusOpen, setPlusOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const pendingFocusRef = useRef(false);

  const voicePhase = voice?.phase ?? "idle";
  const voiceActive = voicePhase === "starting" || voicePhase === "recording" || voicePhase === "finishing";
  const voicePressed = voicePhase === "holding" || voiceActive;
  const voiceWillCancel = Boolean(voice?.willCancel);
  /** 输入框是否真正处于聚焦态（用于语音→文字切换后聚焦失败时重试） */
  const focusedRef = useRef(false);
  /** 输入框遮罩按下的起点 / 位移 / 是否已进入长按录音 */
  const overlayStartRef = useRef({ x: 0, y: 0 });
  const overlayMovedRef = useRef(false);
  const overlayHoldTriggeredRef = useRef(false);

  // 语音模式切回文字模式：TextInput 重新挂载后自动聚焦弹键盘（参考微信键盘切换按钮）；
  // iOS 上刚挂载时 focus 偶发不生效，这里做一次延迟重试（已聚焦则跳过）
  useEffect(() => {
    if (!voice || mode !== "text" || !pendingFocusRef.current) return;
    pendingFocusRef.current = false;
    const tryFocus = () => {
      if (!focusedRef.current) resolvedRef.current?.focus();
    };
    const first = setTimeout(tryFocus, 60);
    const retry = setTimeout(tryFocus, 240);
    return () => {
      clearTimeout(first);
      clearTimeout(retry);
    };
  }, [mode, resolvedRef, voice]);

  // 不可输入时（如顾客会话已结束）回到文字模式，避免停留在只能录音的界面
  useEffect(() => {
    if (!editable && mode !== "text") setMode("text");
  }, [editable, mode]);

  const dismissKeyboard = useCallback(() => {
    resolvedRef.current?.blur();
    Keyboard.dismiss();
    focusedRef.current = false;
    setFocused(false);
  }, [resolvedRef]);

  const toggleVoiceMode = () => {
    if (!voice) return;
    if (mode === "text") {
      dismissKeyboard();
      setPlusOpen(false);
      pendingFocusRef.current = false;
      setMode("voice");
    } else {
      setMode("text");
      pendingFocusRef.current = true;
    }
  };

  const togglePlusPanel = () => {
    if (plusOpen) {
      setPlusOpen(false);
      return;
    }
    // 与微信一致：先收起键盘再展开面板
    dismissKeyboard();
    setPlusOpen(true);
  };

  /** 短按输入框：只聚焦弹键盘；滑动或已进入长按录音的按压不再聚焦 */
  const handleOverlayPress = () => {
    if (overlayMovedRef.current || overlayHoldTriggeredRef.current) return;
    setPlusOpen(false);
    resolvedRef.current?.focus();
  };

  const handleOverlayPressIn = (event: GestureResponderEvent) => {
    const { pageX, pageY } = event.nativeEvent;
    overlayStartRef.current = { x: pageX ?? 0, y: pageY ?? 0 };
    overlayMovedRef.current = false;
    overlayHoldTriggeredRef.current = false;
  };

  const handleOverlayPressMove = (event: GestureResponderEvent) => {
    // 已进入录音后手指上滑是「取消录音」手势：交给 voice hook 实时判定是否会取消
    if (overlayHoldTriggeredRef.current) {
      voice?.onPressMove?.(event);
      return;
    }
    const dx = (event.nativeEvent.pageX ?? 0) - overlayStartRef.current.x;
    const dy = (event.nativeEvent.pageY ?? 0) - overlayStartRef.current.y;
    if (dx * dx + dy * dy > HOLD_MOVE_TOLERANCE_PX * HOLD_MOVE_TOLERANCE_PX) {
      overlayMovedRef.current = true;
    }
  };

  /**
   * 输入框长按达到 500ms：直接用按下时的 pageY 作为起点启动录音（holdDelayMs=0，不再二次等待）。
   * Pressability 在 onLongPress 触发后不会回调 onPress，因此长按录音松手不会误聚焦弹键盘。
   * 若按下后手指明显滑动过（overlayMovedRef），按滑动/拖拽处理，不启动录音。
   */
  const handleOverlayLongPress = (event: GestureResponderEvent) => {
    if (!voice || overlayMovedRef.current) return;
    overlayHoldTriggeredRef.current = true;
    voice.onPressIn(event, { holdDelayMs: 0 });
  };

  const handleOverlayPressOut = (event: GestureResponderEvent) => {
    if (!voice) return;
    voice.onPressOut(event);
  };

  const handlePick = (action: "library" | "camera") => {
    setPlusOpen(false);
    if (action === "library") onPickLibrary();
    else onTakePhoto();
  };

  const showSend = editable && canSend && mode === "text";

  return (
    <View style={{ paddingBottom }} className="border-border/70 bg-card border-t px-3 pt-2.5">
      {errorText ? (
        <Text className="text-destructive px-1 pb-1.5 text-[12px] leading-4">{errorText}</Text>
      ) : null}

      {topSlot}

      {quickPhrases && quickPhrases.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={QUICK_SCROLL_CONTENT_STYLE}
        >
          {quickPhrases.map((phrase) => (
            <Pressable
              key={phrase}
              accessibilityRole="button"
              accessibilityLabel={`${quickPhraseA11yPrefix}：${phrase}`}
              disabled={quickPhrasesDisabled}
              onPress={() => onQuickPhrase?.(phrase)}
              className="bg-accent rounded-full px-3.5 py-1.5 active:opacity-70"
            >
              <Text className="text-primary text-[12px] font-medium">{phrase}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      <View className="flex-row items-end gap-2">
        {voice ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={mode === "text" ? "切换到语音输入" : "切换到键盘输入"}
            disabled={!editable}
            onPress={toggleVoiceMode}
            className="bg-muted h-11 w-11 items-center justify-center rounded-full active:opacity-80"
          >
            <Icon
              as={mode === "text" ? Mic : KeyboardIcon}
              size={20}
              className="text-foreground"
            />
          </Pressable>
        ) : null}

        <View className="min-h-[44px] flex-1 justify-end">
          {voice && mode === "voice" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                voiceActive ? "正在录音，松开发送，上滑取消" : "按住说话，松开发送"
              }
              onPressIn={(event) => voice.onPressIn(event, { holdDelayMs: VOICE_BUTTON_HOLD_DELAY_MS })}
              onPressMove={(event) => voice.onPressMove?.(event)}
              onPressOut={(event) => voice.onPressOut(event)}
              // 允许手指上滑超过取消阈值仍保持按住状态，松手时按 pageY 判定「上滑取消」
              pressRetentionOffset={240}
              className={cn(
                "h-11 items-center justify-center rounded-2xl border active:opacity-90",
                voiceWillCancel
                  ? "border-[#DC2626] bg-[#DC2626]"
                  : voicePressed
                    ? "border-primary bg-primary"
                    : "border-border bg-background",
              )}
            >
              <Text
                className={cn(
                  "text-[15px] font-semibold",
                  voicePressed ? "text-primary-foreground" : "text-foreground",
                )}
              >
                {voiceWillCancel
                  ? "松开 取消"
                  : voicePhase === "recording"
                    ? "松开 发送"
                    : "按住 说话"}
              </Text>
            </Pressable>
          ) : (
            <View className="relative">
              <TextInput
                ref={resolvedRef}
                accessibilityLabel={inputAccessibilityLabel}
                accessibilityHint={inputAccessibilityHint}
                value={value}
                onChangeText={onChangeText}
                placeholder={placeholder}
                placeholderTextColor="#9AA3AF"
                maxLength={maxLength}
                multiline
                maxFontSizeMultiplier={1.3}
                editable={editable}
                onFocus={() => {
                  focusedRef.current = true;
                  setFocused(true);
                  setPlusOpen(false);
                }}
                onBlur={() => {
                  focusedRef.current = false;
                  setFocused(false);
                }}
                className="border-border bg-background text-foreground max-h-[110px] min-h-[44px] rounded-2xl border px-4 py-2.5 text-[15px]"
              />
              {editable && !focused ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    voice
                      ? `${inputAccessibilityLabel}，点按输入文字，长按发语音`
                      : inputAccessibilityLabel
                  }
                  onPress={handleOverlayPress}
                  onPressIn={handleOverlayPressIn}
                  onPressMove={handleOverlayPressMove}
                  onLongPress={voice ? handleOverlayLongPress : undefined}
                  delayLongPress={INPUT_VOICE_LONG_PRESS_MS}
                  onPressOut={handleOverlayPressOut}
                  // 长按录音时允许手指上滑 ≥72px 取消录音，期间保持按压状态直到松手
                  pressRetentionOffset={240}
                  className="absolute inset-0 rounded-2xl"
                />
              ) : null}
            </View>
          )}
        </View>

        {showSend ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="发送"
            onPress={onSend}
            className="bg-primary h-11 items-center justify-center rounded-full px-4 active:opacity-85"
          >
            <Text className="text-primary-foreground text-[15px] font-semibold">发送</Text>
          </Pressable>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={plusOpen ? "收起更多功能" : "更多功能：照片、拍摄"}
            accessibilityState={{ expanded: plusOpen }}
            disabled={!editable}
            onPress={togglePlusPanel}
            className={cn(
              "h-11 w-11 items-center justify-center rounded-full active:opacity-80",
              plusOpen ? "bg-primary" : "bg-muted",
            )}
          >
            <Icon
              as={Plus}
              size={22}
              className={plusOpen ? "text-primary-foreground" : "text-foreground"}
            />
          </Pressable>
        )}
      </View>

      {plusOpen ? (
        <View className="border-border/60 mt-2.5 flex-row flex-wrap border-t pt-3">
          <PlusPanelItem
            icon={Images}
            label="照片"
            accessibilityLabel="照片：从相册选择"
            onPress={() => handlePick("library")}
          />
          <PlusPanelItem
            icon={Camera}
            label="拍摄"
            accessibilityLabel="拍摄：打开相机拍照"
            onPress={() => handlePick("camera")}
          />
        </View>
      ) : null}
    </View>
  );
}