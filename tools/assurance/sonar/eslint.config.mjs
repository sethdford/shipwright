import parser from "@typescript-eslint/parser";
import sonarjs from "eslint-plugin-sonarjs";

export default [
  { ignores: ["**/*.test.ts", "src/testing/**"] },
  {
    ...sonarjs.configs.recommended,
    files: ["src/**/*.ts"],
    linterOptions: { noInlineConfig: true },
    languageOptions: {
      parser,
      parserOptions: { project: "./tsconfig.json", tsconfigRootDir: import.meta.dirname },
    },
  },
];
