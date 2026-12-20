import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** 与网页端（shadcn-vue）一致的 className 合并工具 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}