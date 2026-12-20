import { useColorScheme as useNativeWindColorScheme } from "nativewind";

export type ColorScheme = "light" | "dark";

/**
 * 主题色取向：唯一入口。
 * 业务代码不直接读 Appearance，避免出现「有的页面跟系统、有的页面跟设置」。
 */
export function useColorScheme(): ColorScheme {
  const { colorScheme } = useNativeWindColorScheme();
  return colorScheme === "dark" ? "dark" : "light";
}
