import m from "mithril";
import { basicSetup } from "codemirror";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import Button from "@polyfile/core/ui-kit/button";
import { Spinner } from "@polyfile/core/ui-kit/spinner";
import { apiRequest } from "@polyfile/core/services/apiRequest";
import { ThemeManager } from "@polyfile/core/services/ThemeManager";
import { formatBytes } from "@polyfile/core/utils/format";
import { EDITOR_MAX_FILE_SIZE } from "@polyfile/core/utils/mediaTypes";
import { decodeTextFile } from "./decodeTextFile";
import { editorTheme, syntaxHighlightingExtension } from "./editorTheme";
import { languageKeyFor, loadLanguageExtension } from "./languages";
import { saveEditorFile } from "./saveFile";
import { API_V1_FSNODE_BY_ID } from "./constants/endpoints";

// The dashboard file list; used when the browser refuses to close a tab the
// script did not open (direct URL entry).
const FILES_URL = "/files/";

const LOSSY_CONFIRM =
  "The file is not valid UTF-8, so some characters were replaced while decoding. "
  + "Saving will overwrite the original bytes. Continue?";
const LOSSY_REFUSED = "The file was not opened for editing. Use Download to get the original bytes.";
const TOO_LARGE = "This file is too large to open in the editor. Use Download instead.";
const LOAD_FAILED = "Could not open the file.";
const SAVE_FAILED = "Could not save the file.";
// How long the post-save confirmation hint stays visible.
const SAVED_HINT_MS = 2000;

/**
 * Read the node data embedded by `storage/editor.html` for this page load.
 *
 * @returns {{node_id: string, name: string, size: number, download_url: string}|null}
 *   The embedded data, or null when the element is missing or unreadable.
 */
export const readEditorData = () => {
  const element = document.getElementById("editor-data");
  if (!element) {
    return null;
  }
  try {
    return JSON.parse(element.textContent);
  } catch {
    return null;
  }
};

/**
 * Fetch the node detail, download the file and decode it for editing.
 *
 * The embedded page data has no `parent_id` (touch needs it) nor the write
 * capability, so the node detail is fetched alongside the download.
 *
 * @param {{node_id: string, name: string, size: number, download_url: string}} data -
 *   The embedded editor data.
 * @returns {Promise<Object>} `{phase: "ready", text, language, lossy, parentId,
 *   canWrite}` or `{phase: "refused", message}` when the file must not be edited.
 */
export const loadEditorFile = async (data) => {
  if ((data.size ?? 0) > EDITOR_MAX_FILE_SIZE) {
    return { phase: "refused", message: TOO_LARGE };
  }

  // Bypass the HTTP cache so a reopened editor always reads the current bytes.
  const cacheBustedUrl = `${data.download_url}${data.download_url.includes("?") ? "&" : "?"}_=${Date.now()}`;

  const [detail, bytes] = await Promise.all([
    apiRequest(m.buildPathname(API_V1_FSNODE_BY_ID, { id: data.node_id })),
    apiRequest(cacheBustedUrl, { responseType: "arraybuffer" }),
  ]);

  const decoded = decodeTextFile(bytes);
  // The approved plan mandates a native confirm for the lossy-decode warning.
  // eslint-disable-next-line no-alert
  if (decoded.lossy && !window.confirm(LOSSY_CONFIRM)) {
    return { phase: "refused", message: LOSSY_REFUSED };
  }

  const language = await loadLanguageExtension(languageKeyFor(data.name, detail.current?.mime_type));
  return {
    phase: "ready",
    text: decoded.text,
    language,
    lossy: decoded.lossy,
    parentId: detail.current?.parent_id ?? null,
    canWrite: Boolean(detail.current?.access?.can_write),
  };
};

/**
 * Send the editor content to the server (replace-upload session + raw body).
 *
 * @param {Object} state - Page state; receives `saving`, `saveError`, `dirty`.
 * @param {{name: string}} data - The embedded editor data.
 * @returns {Promise<void>}
 */
export const saveCurrentFile = async (state, data) => {
  if (!state.canWrite || state.saving || !state.dirty) {
    return;
  }

  state.saving = true;
  state.saveError = "";
  m.redraw();

  // Captured before the request so a document edited while the save is in
  // flight is not silently reported as saved.
  const savedDoc = state.editorView.state.doc;

  try {
    await saveEditorFile({
      name: data.name,
      parentId: state.parentId,
      text: savedDoc.toString(),
    });
    // `state` is this component's own object; no concurrent writer races it.
    if (savedDoc.eq(state.editorView.state.doc)) {
      state.dirty = false;
      state.savedHint = true;
      clearTimeout(state.savedHintTimer);
      state.savedHintTimer = setTimeout(() => {
        state.savedHint = false;
        m.redraw();
      }, SAVED_HINT_MS);
    }
  } catch (error) {
    state.saveError = error?.detail || SAVE_FAILED;
  } finally {
    state.saving = false;
    m.redraw();
  }
};

/**
 * Build the CodeMirror extension list for the loaded file.
 *
 * The custom highlight style is appended after `basicSetup` (which carries a
 * light-only default as a *fallback*) so it wins; the keymap comes last so
 * Ctrl/Cmd+S is not shadowed by the default bindings.
 *
 * @param {Object} state - Page state; reads `dirty`, `language`.
 * @param {{name: string}} data - The embedded editor data.
 * @returns {Array} CodeMirror extensions.
 */
export const buildExtensions = (state, data) => {
  const extensions = [
    basicSetup,
    editorTheme,
    syntaxHighlightingExtension,
    EditorView.lineWrapping,
    EditorView.updateListener.of((update) => {
      if (!update.docChanged) {
        return;
      }
      state.dirty = true;
      // Typing invalidates the post-save hint. The Save button's disabled
      // state depends on `dirty`, and CM6 events fire outside Mithril's
      // redraw cycle, so ask for an explicit redraw.
      if (state.savedHint) {
        clearTimeout(state.savedHintTimer);
        state.savedHint = false;
      }
      m.redraw();
    }),
    keymap.of([
      {
        key: "Ctrl-S",
        run: () => {
          saveCurrentFile(state, data);
          return true;
        },
      },
      {
        key: "Cmd-S",
        run: () => {
          saveCurrentFile(state, data);
          return true;
        },
      },
    ]),
  ];

  if (state.language) {
    extensions.push(state.language);
  }

  return extensions;
};

/**
 * The editor page: file header on top, editor body below.
 */
export const EditorPage = {
  oncreate(vnode) {
    const { state } = vnode;
    Object.assign(state, {
      phase: "loading",
      message: "",
      text: "",
      language: null,
      lossy: false,
      parentId: null,
      canWrite: false,
      dirty: false,
      saving: false,
      saveError: "",
      savedHint: false,
      savedHintTimer: null,
      // Never named `view`: mithril keeps the component's view method on
      // `state` (Object.create(EditorPage)); assigning to it would shadow
      // the method and break the next redraw.
      editorView: null,
    });

    state.onBeforeUnload = (event) => {
      if (!state.dirty) {
        return;
      }
      event.preventDefault();
      // Legacy browsers show the confirmation only for a non-empty value.
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", state.onBeforeUnload);

    loadEditorFile(vnode.attrs.data)
      .then((result) => {
        Object.assign(state, result);
        m.redraw();
      })
      .catch((error) => {
        state.phase = "error";
        state.message = error?.detail || LOAD_FAILED;
        m.redraw();
      });
  },

  onremove(vnode) {
    window.removeEventListener("beforeunload", vnode.state.onBeforeUnload);
    clearTimeout(vnode.state.savedHintTimer);
    vnode.state.editorView?.destroy();
    vnode.state.editorView = null;
  },

  view(vnode) {
    const { data } = vnode.attrs;
    const { state } = vnode;

    // Mount CM6 into the editor-host div. When `phase` flips loading→ready the
    // placeholder and editor-host vnodes carry the same "div" tag, so mithril
    // reuses the DOM node and fires `onupdate` instead of `oncreate`; both
    // hooks therefore mount, guarded so the view is only built once. CM6 takes
    // over the div and mithril never diffs its children.
    const mountEditor = (hostVnode) => {
      if (state.editorView || state.phase !== "ready") {
        return;
      }
      state.editorView = new EditorView({
        state: EditorState.create({
          doc: state.text,
          extensions: buildExtensions(state, data),
        }),
        parent: hostVnode.dom,
      });
    };

    return m("div.editor-app.d-flex.flex-column", [
      m("header.editor-header", [
        m("h1.h6.mb-0.text-truncate", { title: data.name }, data.name),
        m("span.editor-size.text-muted.ms-2", formatBytes(data.size)),
        m("div.ms-auto.d-flex.gap-2.align-items-center", [
          state.savedHint && m("span.text-success.small", "Saved"),
          state.phase === "ready" && state.canWrite && m(
            Button,
            {
              disabled: state.saving || !state.dirty,
              title: state.dirty ? "Save changes" : "No unsaved changes",
              onclick: () => saveCurrentFile(state, data),
            },
            // Spinner goes before the label; see AGENTS.md §7.
            [state.saving && m(Spinner, { class: "spinner-border-sm me-1" }), "Save"],
          ),
          m(
            Button,
            {
              class: "btn-outline-secondary",
              onclick: () => window.open(data.download_url),
            },
            "Download",
          ),
          m(
            Button,
            {
              class: "btn-outline-secondary",
              onclick: () => {
                window.close();
                // Browsers refuse to close tabs the script did not open.
                if (!window.closed) {
                  window.location.assign(FILES_URL);
                }
              },
            },
            "Close",
          ),
        ]),
      ]),
      state.saveError && m("div.alert.alert-danger.py-1.px-3.mb-0", state.saveError),
      state.lossy && state.phase === "ready" && m(
        "div.alert.alert-warning.py-1.px-3.mb-0",
        "File content was not valid UTF-8; invalid characters were replaced. "
        + "Saving overwrites them.",
      ),
      state.phase === "ready"
        ? m("div.editor-host.flex-grow-1", {
            oncreate: mountEditor,
            onupdate: mountEditor,
          })
        : m("div.editor-placeholder.flex-grow-1.d-flex.align-items-center.justify-content-center", [
            state.phase === "loading" ? m(Spinner) : null,
            state.message ? m("p.mb-0.text-center.px-3", state.message) : null,
          ]),
    ]);
  },
};

const data = readEditorData();
if (data) {
  // The server-rendered <html data-bs-theme> is authoritative; resolve an
  // `auto` preference against the OS before the first render.
  ThemeManager.init();

  // Mount into a dedicated container instead of <body>: whitespace text nodes
  // around the script tags would break Mithril's sibling-walk removal
  // (see apps/dashboard/index.js). m.mount (like m.route, unlike m.render)
  // registers the root so the page's m.redraw() calls take effect; mounted
  // components receive no attrs, so the embedded data is closed over.
  const mountRoot = document.createElement("div");
  document.body.appendChild(mountRoot);
  m.mount(mountRoot, { view: () => m(EditorPage, { data }) });
}