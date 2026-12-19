/// <reference types="vite/client" />

declare global {
  interface ImportMetaEnv {
    readonly VITE_API_BASE_URL?: string;
  }

  interface ImportMeta {
    readonly env: ImportMetaEnv;
  }

  interface Window {
    /** preload 暴露的桌面原生能力（浏览器直接打开渲染层时为 undefined） */
    posDesktop?: import("@ipc/ipc").DesktopApi;
  }
}

export {};
