/**
 * Babel：Expo 预设 + NativeWind 的 JSX 转换。
 * jsxImportSource=nativewind 让 className 在编译期被转换为样式函数调用，
 * 因此 className 只能出现在 RN 内置组件与 forwardRef 过的 UI 组件上。
 */
module.exports = function babelConfig(api) {
  api.cache(true);
  return {
    presets: [
      ["babel-preset-expo", { jsxImportSource: "nativewind" }],
      "nativewind/babel",
    ],
  };
};
