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

/**
 * Security hotspots. Sonar asks a person to look at each one; these were looked at and are safe.
 * One entry per file and rule, with the reason. Never add one to silence a bug or a code smell.
 */
const REVIEWED_HOTSPOTS = [
  {
    file: "src/adapters/a2a/http-a2a-client.ts",
    rule: "sonarjs/no-hardcoded-ip",
    reason: "the cloud metadata address is on the list of hosts that are refused",
  },
  {
    file: "src/contexts/quality/domain/browser-proof.ts",
    rule: "sonarjs/no-hardcoded-ip",
    reason: "the cloud metadata address is refused here",
  },
  {
    file: "src/contexts/governance/domain/ebpf-lsm.ts",
    rule: "sonarjs/no-hardcoded-ip",
    reason: "the IPv6 cloud metadata address is refused here",
  },
  {
    file: "src/contexts/platform/application/moonshots-w1.ts",
    rule: "sonarjs/no-hardcoded-ip",
    reason:
      "the self-check asks that the cloud metadata address is refused; nothing connects to it",
  },
  {
    file: "src/contexts/governance/application/iac-cli.ts",
    rule: "sonarjs/no-hardcoded-ip",
    reason: "a private range in the example that `iac demo` checks",
  },
  {
    file: "src/adapters/agent/sandbox-policy.ts",
    rule: "sonarjs/publicly-writable-directories",
    reason: "a private tmpfs inside the container, not the host's /tmp",
  },
];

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
  ...REVIEWED_HOTSPOTS.map(({ file, rule }) => ({ files: [file], rules: { [rule]: "off" } })),
];
