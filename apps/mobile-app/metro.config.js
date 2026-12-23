const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, "../..");

const config = getDefaultConfig(projectRoot);

/**
 * pnpm 单仓下的 Metro 解析：
 * 1. watchFolders 覆盖整个仓库，改 packages/shared 立即热更新（共享包是源码分发，不预编译）；
 * 2. nodeModulesPaths 显式声明两层 node_modules，保证 pnpm 软链下的依赖可解析；
 * 3. 自定义 resolveRequest：packages/* 内部按 NodeNext 风格写 `./x.js` 说明符，
 *    而磁盘上是 `x.ts`。Metro 不做 .js → .ts 的映射，这里补上，否则共享包一引入就红。
 */
// 只监听移动端的 workspace 依赖（packages/shared），不要把整个单仓根目录（含 .git、docs、其他端）
// 交给 Windows 下的 Metro 文件监听器；否则 watch 模式启动会长时间卡在文件扫描阶段。
config.watchFolders = [path.resolve(workspaceRoot, "packages/shared")];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, "node_modules"),
  path.resolve(workspaceRoot, "node_modules"),
];
// 不要开 disableHierarchicalLookup：pnpm 的传递依赖（如 expo-router → @expo/metro-runtime）
// 只存在于软链目录层级里，关掉层级查找会直接解析失败。

const upstreamResolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  try {
    return context.resolveRequest(context, moduleName, platform);
  } catch (error) {
    if (moduleName.endsWith(".js")) {
      const base = moduleName.slice(0, -3);
      for (const ext of [".ts", ".tsx"]) {
        try {
          return context.resolveRequest(context, base + ext, platform);
        } catch {
          // 继续尝试下一个扩展名
        }
      }
    }
    throw error;
  }
};

module.exports = withNativeWind(config, {
  input: "./global.css",
  // RN Reusables 的尺寸按 16px 根字号设计；不显式指定会按 14px 内联 rem，整体缩水
  inlineRem: 16,
});
