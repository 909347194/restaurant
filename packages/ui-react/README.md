# @restaurant/ui-react

顾客小程序共享 React 组件库，与 `@restaurant/ui`（shadcn-vue）保持同一套语义 token 与 cva / cn API 风格。

- 组件基于 `@tarojs/components`（`View` / `Text` / `Input` / `ScrollView`），样式为 Tailwind CSS 4 类名，使用 `bg-primary`、`bg-card`、`text-foreground`、`border-border` 等 shadcn 语义 token。
- 宿主小程序需在主题根节点（如 `.theme-*`）把语义 token 映射到自己的主题变量；同时把 `@theme inline` 放在 Tailwind 入口 CSS（不要放在被 `@import` 的子文件中），并 `@source` 本包 `src` 目录。
- 当前导出：`Button`、`Badge`、`Card`（Header/Title/Description/Action/Content/Footer）、`Sheet`（Header/Title/Description/Footer）、`Stepper`（别名 `QuantityStepper`）、`EmptyState`、`Input`、`Label`、`Spinner`、`cn`、`buttonVariants`、`badgeVariants`、`spinnerVariants`。
