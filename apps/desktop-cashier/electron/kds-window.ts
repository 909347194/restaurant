/**
 * 后厨第二屏的选屏纯函数（可单测，不依赖 Electron）。
 * 策略：优先用外接显示器（第二块屏），没有外接屏则退回主屏全屏。
 * 门店场景常见形态：一台电脑 + 一块接在这台电脑上的后厨显示器 → 第二块屏即后厨屏。
 */

export interface DisplayLike {
  id: number;
  bounds: { x: number; y: number; width: number; height: number };
  /** Electron 新版：true=内屏，false=外接屏 */
  internal?: boolean;
  /** Electron 旧版主屏标记（新版已移除，保留兼容） */
  primary?: boolean;
}

export interface KdsWindowPlacement {
  x: number;
  y: number;
  width: number;
  height: number;
  /** 有独立外接屏时进全屏；退回主屏时也全屏（后厨看板应常占满屏） */
  fullscreen: boolean;
}

/**
 * 选择第二屏位置：
 * - >=2 块屏：取第一块外接屏（internal=false；旧版按 primary=false），用其 workArea 全尺寸；
 * - 仅 1 块屏：退回该屏全尺寸（同一台电脑临时看）。
 * 入参用 DisplayLike（只依赖 bounds/internal/primary），便于测试注入假显示器。
 */
export function pickKdsPlacement(displays: readonly DisplayLike[]): KdsWindowPlacement | null {
  if (displays.length === 0) return null;
  const isExternal = (d: DisplayLike): boolean =>
    typeof d.internal === "boolean" ? !d.internal : d.primary === false;
  const target = displays.find(isExternal) ?? displays[0]!;
  const { x, y, width, height } = target.bounds;
  return { x, y, width, height, fullscreen: true };
}
