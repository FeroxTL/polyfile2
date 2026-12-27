import { EditorView } from "@codemirror/view";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";

/**
 * Editor chrome theme built on Bootstrap CSS variables.
 *
 * Using `var(--bs-*)` means the editor follows the page's `data-bs-theme`
 * automatically - no dark-mode facet or reconfiguration is needed.
 */
export const editorTheme = EditorView.theme({
  "&": {
    backgroundColor: "var(--bs-body-bg)",
    color: "var(--bs-body-color)",
    fontSize: "0.875rem",
  },
  "&.cm-editor": {
    height: "100%",
  },
  ".cm-content": {
    caretColor: "var(--bs-body-color)",
    fontFamily: "var(--bs-font-monospace)",
    padding: "0.5rem 0",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--bs-body-color)",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-selectionBackground, ::selection": {
    backgroundColor: "var(--bs-secondary-bg)",
  },
  ".cm-gutters": {
    backgroundColor: "var(--bs-body-bg)",
    color: "var(--bs-tertiary-color)",
    border: "none",
    borderRight: "var(--bs-border-width) solid var(--bs-border-color)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "var(--bs-tertiary-bg)",
  },
  ".cm-activeLine": {
    backgroundColor: "var(--bs-tertiary-bg)",
  },
  ".cm-matchingBracket, .cm-nonmatchingBracket": {
    backgroundColor: "var(--bs-secondary-bg)",
  },
  ".cm-panels": {
    backgroundColor: "var(--bs-body-bg)",
    color: "var(--bs-body-color)",
  },
});

/**
 * Syntax highlighter extension driven by `--pf-syntax-*` CSS variables.
 *
 * `basicSetup` ships a light-only `defaultHighlightStyle` as a *fallback*;
 * adding this as a main highlighter overrides it, and the variable-backed
 * colors let the same style serve light and dark themes (see `editor.scss`).
 *
 * `tags.function(tags.name)` deliberately uses the `name` base so it also
 * matches the `function(variableName)` / `function(propertyName)` tags that
 * language parsers emit for calls.
 */
// A bare `HighlightStyle` is not a valid extension; `syntaxHighlighting`
// wraps it so `EditorState.create` accepts it.
export const syntaxHighlightingExtension = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.comment, color: "var(--pf-syntax-comment)" },
    { tag: [tags.string, tags.special(tags.string)], color: "var(--pf-syntax-string)" },
    { tag: [tags.number, tags.bool, tags.atom], color: "var(--pf-syntax-number)" },
    { tag: tags.keyword, color: "var(--pf-syntax-keyword)" },
    { tag: tags.function(tags.name), color: "var(--pf-syntax-function)" },
    {
      tag: [tags.typeName, tags.className, tags.namespace, tags.tagName],
      color: "var(--pf-syntax-type)",
    },
    { tag: [tags.link, tags.url], color: "var(--pf-syntax-link)", textDecoration: "underline" },
    { tag: tags.heading, fontWeight: "bold" },
    { tag: tags.emphasis, fontStyle: "italic" },
    { tag: tags.strong, fontWeight: "bold" },
    { tag: tags.invalid, color: "var(--bs-danger-emphasis)" },
  ])
);