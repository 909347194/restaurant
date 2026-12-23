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
 * - 中间输入框：未聚焦时由透明遮罩接管点击——短按聚焦弹键盘，长按 320ms 进入录音且不聚焦，
 *   所以按住取消/发送语音全程都不会唤起键盘（避免原来的 TextInput.onPressIn 先弹键盘）；
 * - 右侧：有文字时显示「发送」，为空时显示「＋」；点「＋」收起键盘并展开底部功能面板（照片 / 拍摄），
 *   与微信一致（先收起键盘再出面板，两者不同时出现）；
 * - 快捷短语横滑胶囊保留在输入行上方，一点即发。
 */
export interface ChatComposerVoice {
  phase: VoiceRecorderPhase;
  onPressIn: (event?: GestureResponderEvent, options?: { holdDelayMs?: number }) => void;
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
  /**
   * 本次按压是否真的进入了录音/准备录音（用于区分「短按聚焦输入框」与「长按录音松手」）。
   * 不能直接读 voice.phase：松手后 phase 变 finishing 是异步渲染，Pressable 的 onPress
   * 会先于重渲染触发，导致长按录音松手后误聚焦而弹出键盘。
   */
  const voiceHoldStartedRef = useRef(false);

  useEffect(() => {
    if (voiceActive) voiceHoldStartedRef.current = true;
  }, [voiceActive]);

  // 语音模式切回文字模式：TextInput 重新挂载后自动聚焦弹键盘（参考微信键盘切换按钮）
  useEffect(() => {
    if (!voice || mode !== "text" || !pendingFocusRef.current) return;
    pendingFocusRef.current = false;
    const timer = setTimeout(() => resolvedRef.current?.focus(), 60);
    return () => clearTimeout(timer);
  }, [mode, resolvedRef, voice]);

  // 不可输入时（如顾客会话已结束）回到文字模式，避免停留在只能录音的界面
  useEffect(() => {
    if (!editable && mode !== "text") setMode("text");
  }, [editable, mode]);

  const dismissKeyboard = useCallback(() => {
    resolvedRef.current?.blur();
    Keyboard.dismiss();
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

  const handleOverlayPress = () => {
    // 长按录音松手后不聚焦：发送或取消语音都不再唤起键盘
    if (voice && voiceHoldStartedRef.current) return;
    setPlusOpen(false);
    resolvedRef.current?.focus();
  };

  const handleOverlayPressIn = (event: GestureResponderEvent) => {
    voiceHoldStartedRef.current = false;
    voice?.onPressIn(event);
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
              onPressIn={(event) => voice.onPressIn(event, { holdDelayMs: 0 })}
              onPressOut={(event) => voice.onPressOut(event)}
              // 允许手指上滑超过取消阈值仍保持按住状态，松手时按 pageY 判定「上滑取消」
              pressRetentionOffset={240}
              className={cn(
                "h-11 items-center justify-center rounded-2xl border active:opacity-90",
                voiceActive ? "border-primary bg-primary" : "border-border bg-background",
              )}
            >
              <Text
                className={cn(
                  "text-[15px] font-semibold",
                  voiceActive ? "text-primary-foreground" : "text-foreground",
                )}
              >
                {voicePhase === "recording" ? "松开 发送" : "按住 说话"}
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
                editable={editable}
                onFocus={() => {
                  setFocused(true);
                  setPlusOpen(false);
                }}
                onBlur={() => setFocused(false)}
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
                  onPressIn={voice ? handleOverlayPressIn : undefined}
                  onPressOut={voice ? (event) => voice.onPressOut(event) : undefined}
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