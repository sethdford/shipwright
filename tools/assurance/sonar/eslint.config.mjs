import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import parser from "@typescript-eslint/parser";
import sonarjs from "eslint-plugin-sonarjs";

const require = createRequire(import.meta.url);
const plugin = dirname(dirname(require.resolve("eslint-plugin-sonarjs")));

/** Sonar runs some rules on JavaScript only. Each rule says so in its own metadata. */
function isForTypeScript(name) {
  const key = /S\d+/.exec(sonarjs.rules[name.replace("sonarjs/", "")].meta.docs.url)?.[0];
  return require(join(plugin, "cjs", key, "generated-meta.js")).languages.includes("ts");
}

const { rules, ...recommended } = sonarjs.configs.recommended;

export default [
  { ignores: ["**/*.test.ts", "src/testing/**"] },
  {
    ...recommended,
    files: ["src/**/*.ts"],
    rules: Object.fromEntries(Object.entries(rules).filter(([name]) => isForTypeScript(name))),
    linterOptions: { noInlineConfig: true },
    languageOptions: {
      parser,
      parserOptions: { project: "./tsconfig.json", tsconfigRootDir: import.meta.dirname },
    },
  },
];
