import path from "node:path";

import { defineConfig, type UserConfigExport } from "@tarojs/cli";
import { WeappTailwindcss } from "weapp-tailwindcss/webpack";

import devConfig from "./dev";
import prodConfig from "./prod";

const projectRoot = path.resolve(__dirname, "..");

/**
 * Taro 4 构建配置（webpack5）。
 * - 只产出小程序端（P0 为 weapp），不产出 H5（H5 永远归 apps/web-consumer）；
 * - Tailwind CSS 4：CSS 入口 `src/styles/index.css`，由 weapp-tailwindcss 兼容小程序类名/单位；
 * - 兼容共享包 NodeNext 风格的 `./x.js` 源码说明符（packages/shared、packages/consumer-core、packages/ui-react 源码直出）。
 */
export default defineConfig<"webpack5">(async (merge) => {
  const baseConfig: UserConfigExport<"webpack5"> = {
    projectName: "miniapp-consumer",
    date: "2026-12-21",
    designWidth: 750,
    deviceRatio: {
      640: 2.34 / 2,
      750: 1,
      375: 2,
      828: 1.81 / 2,
    },
    sourceRoot: "src",
    outputRoot: "dist",
    alias: {
      "@": path.resolve(projectRoot, "src"),
    },
    plugins: [],
    defineConstants: {},
    copy: {
      patterns: [],
      options: {},
    },
    framework: "react",
    compiler: {
      type: "webpack5",
      prebundle: {
        enable: false,
      },
    },
    cache: {
      enable: false,
    },
    mini: {
      // 共享包直接消费 TS 源码（@restaurant/shared / consumer-core），需纳入 babel 编译范围
      compile: {
        include: [
          path.resolve(projectRoot, "../../packages/shared/src"),
          path.resolve(projectRoot, "../../packages/consumer-core/src"),
          path.resolve(projectRoot, "../../packages/ui-react/src"),
        ],
      },
      postcss: {
        pxtransform: {
          enable: true,
          config: {},
        },
        url: {
          enable: true,
          config: {
            limit: 1024,
          },
        },
        cssModules: {
          enable: false,
          config: {
            namingPattern: "module",
            generateScopedName: "[name]__[local]___[hash:base64:5]",
          },
        },
      },
      webpackChain(chain) {
        // packages/* 按 NodeNext 写法引用 `./x.js`，磁盘上是 `x.ts`；补充扩展名别名
        chain.merge({
          resolve: {
            // Taro 把 `@tarojs/components` 别名到 `@tarojs/plugin-platform-weapp/dist/components-react`，
            // 共享包源码（packages/ui-react）作为 issuer 解析该别名时，需要回退到小程序自己的 node_modules
            modules: [path.resolve(projectRoot, "node_modules"), "node_modules"],
            extensionAlias: {
              ".js": [".ts", ".tsx", ".js"],
              ".mjs": [".mts", ".mjs"],
              ".cjs": [".cts", ".cjs"],
            },
          },
        });

        chain.merge({
          plugin: {
            install: {
              plugin: WeappTailwindcss,
              args: [
                {
                  appType: "taro",
                  rem2rpx: true,
                  injectAdditionalCssVarScope: true,
                  cssEntries: [path.resolve(projectRoot, "src/styles/index.css")],
                  tailwindcss: {
                    version: 4,
                  },
                },
              ],
            },
          },
        });
      },
    },
  };

  if (process.env.NODE_ENV === "development") {
    return merge({}, baseConfig, devConfig);
  }
  return merge({}, baseConfig, prodConfig);
});