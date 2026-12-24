import globals from "globals";
import js from "@eslint/js";
import css from "@eslint/css";
import { defineConfig } from "eslint/config";

export default defineConfig([
  {
    // `local/` is gitignored scratch (bug reproductions, debug bundles).
    ignores: ["dist/**", "local/**"],
  },
  {
    files: ["**/*.{js,mjs,cjs}"], languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: globals.browser
    },
    rules: {
      ...js.configs.all.rules,
      "sort-imports": "off",
      "id-length": "off",
      "no-warning-comments": "off",
      "one-var": "off",
      "sort-keys": "off",
      "max-statements": "off",
      "no-console": "warn",
      "max-lines": ["warn", { "max": 1000 }],
      "max-lines-per-function": [
        "warn",
        {
          "max": 150,
          "skipBlankLines": true,
          "skipComments": true,
          "IIFEs": false
        }
      ],
      "no-ternary": "off",
      "no-magic-numbers": ["warn", {
        "ignore": [-1, 0, 1, 2],
      }],
      "no-plusplus": "off",
      // TODO: enable
      "camelcase": "off",
      // TODO: enable
      "no-underscore-dangle": "off",
      "func-style": "off",
      "capitalized-comments": [
        "warn",
        "always",
        {
          ignoreConsecutiveComments: true
        }
      ],
      "no-unused-vars": "warn",
      "max-params": "off",
      "max-len": ["error", { "code": 120 }],
    }
  },
  {
    // Tests use raw sizes/limits as fixtures and long harness functions;
    // these limits matter for src, not for test files.
    files: ["**/__tests__/**"],
    rules: {
      "no-magic-numbers": "off",
      "max-lines-per-function": "off",
      "max-lines": "off",
    },
  },
  {
    files: ["config/**/*.cjs"],
    languageOptions: {
      sourceType: "commonjs",
      globals: {
        ...globals.node,
      },
    },
    rules: {
      "prefer-named-capture-group": "off",
      "require-unicode-regexp": "off",
    },
  },
  { files: ["**/*.css"], plugins: { css }, language: "css/css" },
]);
