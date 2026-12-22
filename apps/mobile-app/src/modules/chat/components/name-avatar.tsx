import { View } from "react-native";

import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";

/**
 * 文字头像（参考微信/钉钉群聊）：取姓名首字 + 按姓名确定性配色。
 * 后端目前不下发头像图片，这里用确定性配色保证同一个人在所有设备上颜色一致。
 * 色板统一为茶墨绿体系的低饱和底 + 深字，不引入高饱和撞色。
 */
const AVATAR_TONES = [
  { bg: "#DCF5E8", fg: "#0B7A46" },
  { bg: "#F4E6C8", fg: "#8A5A12" },
  { bg: "#E6DFF2", fg: "#5B3F86" },
  { bg: "#DCE9F2", fg: "#2A5B7A" },
  { bg: "#F6DDD5", fg: "#9C3F2A" },
] as const;

export function avatarTone(seed: string): { bg: string; fg: string } {
  // FNV-1a + 旋转：让"王/李/赵"这类单字姓名也能均匀落到不同色板，
  // 而不是被相邻码点挤到同一个颜色里（群里一片同色头像会认不出人）。
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  hash = (hash ^ (hash >>> 15)) >>> 0;
  return AVATAR_TONES[hash % AVATAR_TONES.length] ?? AVATAR_TONES[0];
}

export function avatarInitial(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.slice(0, 1).toUpperCase() : "?";
}

export interface NameAvatarProps {
  name: string;
  size?: number;
  className?: string;
}

export function NameAvatar({ name, size = 36, className }: NameAvatarProps) {
  const tone = avatarTone(name);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: tone.bg }}
      className={cn("items-center justify-center", className)}
    >
      <Text
        style={{
          color: tone.fg,
          fontSize: Math.round(size * 0.42),
          lineHeight: Math.round(size * 0.56),
        }}
        className="font-semibold"
      >
        {avatarInitial(name)}
      </Text>
    </View>
  );
}
