import { defineConfig } from "vite-plus";

const ignorePatterns = ["**/node_modules/**", "**/dist/**", "**/coverage/**"];

export default defineConfig({
  fmt: {
    printWidth: 80,
    useTabs: false,
    sortPackageJson: false,
    ignorePatterns: [
      ...ignorePatterns,
      "**/tsconfig*.json",
      "**/package.json",
      "**/*.{css,svg,html,md,mdx,yaml,yml}",
    ],
    overrides: [{ files: ["**/*.{json,jsonc}"], options: { useTabs: true } }],
  },
  lint: {
    ignorePatterns,
    plugins: ["typescript", "unicorn", "oxc"],
    categories: { correctness: "error" },
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: {
      "vite-plus/prefer-vite-plus-imports": "error",
      "no-param-reassign": "error",
      "no-unused-vars": [
        "error",
        {
          varsIgnorePattern: "^_",
          argsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
      "no-else-return": "error",
    },
    options: { typeAware: false, typeCheck: false },
  },
  test: {
    projects: ["packages/protocol", "apps/runner"],
  },
});
