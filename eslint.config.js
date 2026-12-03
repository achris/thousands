import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/", "node_modules/", ".agents/skills/", ".claude/skills/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
  {
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
  },
  {
    // The rules engine must stay pure: no Foundry, PF2e, or DOM globals, and no adapter imports.
    files: ["src/rules/**/*.ts"],
    rules: {
      "no-restricted-globals": [
        "error",
        ...[
          "game",
          "foundry",
          "CONFIG",
          "Hooks",
          "ui",
          "canvas",
          "ChatMessage",
          "document",
          "window",
        ].map((name) => ({
          name,
          message: "src/rules must not reference Foundry, PF2e, or DOM globals.",
        })),
      ],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "../study/*",
                "../befriend/*",
                "../influence/*",
                "../ruse/*",
                "../*/foundry*",
              ],
              message: "src/rules must stay pure and must not import workflow or Foundry adapters.",
            },
          ],
        },
      ],
    },
  },
);
