/**
 * 声明 CSS 副产物：global.css 由 NativeWind 在打包期处理，
 * 但 TS 需要知道 "*.css" 是合法模块，否则 `import "../global.css"` 报 TS2882。
 */
declare module "*.css";
