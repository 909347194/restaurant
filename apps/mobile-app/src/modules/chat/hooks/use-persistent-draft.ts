import { useCallback, useEffect, useRef, useState } from "react";

import { readChatDraft, removeChatDraft, writeChatDraft } from "../lib/draft-store";

const WRITE_DEBOUNCE_MS = 250;

/**
 * 带本地持久化的输入草稿（按 key 隔离：账号 + 会话）。
 *
 * - 切换会话/账号时立即不再展示上一会话的草稿（state 带 key 判定），旧草稿在切走前落盘；
 * - 读回前用户已开始输入的，以用户输入为准（dirtyRef 防异步读回覆盖）；
 * - 输入后 250ms 防抖落盘，离开页面立即补写，避免切页/杀进程丢草稿。
 */
export function usePersistentDraft(key: string | null): {
  value: string;
  setValue: (next: string) => void;
  clear: () => void;
} {
  const [state, setState] = useState<{ key: string | null; value: string }>({
    key,
    value: "",
  });
  const valueRef = useRef("");
  const keyRef = useRef<string | null>(key);
  const dirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const currentKey = keyRef.current;
    if (!currentKey) return;
    void writeChatDraft(currentKey, valueRef.current);
  }, []);

  useEffect(() => {
    keyRef.current = key;
    dirtyRef.current = false;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    valueRef.current = "";
    setState((prev) => (prev.key === key ? prev : { key, value: "" }));
    if (!key) return undefined;
    let cancelled = false;
    void readChatDraft(key).then((saved) => {
      if (cancelled || dirtyRef.current || keyRef.current !== key) return;
      valueRef.current = saved;
      setState({ key, value: saved });
    });
    return () => {
      cancelled = true;
      // 离开页面/切会话时把尚未落盘的内容立即写入（防抖窗口内不丢）
      if (dirtyRef.current) flush();
    };
  }, [key, flush]);

  const setValue = useCallback((next: string) => {
    dirtyRef.current = true;
    valueRef.current = next;
    const currentKey = keyRef.current;
    setState({ key: currentKey, value: next });
    if (!currentKey) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void writeChatDraft(currentKey, next);
    }, WRITE_DEBOUNCE_MS);
  }, []);

  const clear = useCallback(() => {
    dirtyRef.current = false;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    valueRef.current = "";
    const currentKey = keyRef.current;
    setState({ key: currentKey, value: "" });
    if (currentKey) void removeChatDraft(currentKey);
  }, []);

  return { value: state.key === key ? state.value : "", setValue, clear };
}
