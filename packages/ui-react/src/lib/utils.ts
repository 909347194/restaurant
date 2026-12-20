import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** 合并 Tailwind 类名（与 Web 端 `@restaurant/ui` 的 cn 语义一致） */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
