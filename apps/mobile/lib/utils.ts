import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** 条件类名合并：后者覆盖前者的同族 Tailwind 冲突（RN Reusables 所有组件都依赖它） */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
