// 四端共享 ESLint flat config：继承各包配置前先在此统一基础规则
import eslint from "@eslint/js";

export default [
  eslint.configs.recommended,
  {
    rules: {
      "no-console": ["warn", { allow: ["warn", "error"] }],
      eqeqeq: ["error", "always"],
    },
  },
];
