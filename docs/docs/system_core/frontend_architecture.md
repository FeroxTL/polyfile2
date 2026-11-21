# Frontend architecture

## Technology stack

- **Framework**: [Mithril.js](https://mithril.js.org/) 2.3.8
- **UI Framework**: [Bootstrap](https://getbootstrap.com/) 5.3.8
- **Icons**: [Font Awesome](https://fontawesome.com/) 7.3.1
- **Keybindings**: [tinykeys](https://github.com/jamiebuilds/tinykeys) 4.0.1
- **Build tool**: [Webpack](https://webpack.js.org/) 5.108.4
- **Testing**: [Vitest](https://vitest.dev/) 5.0.5 with coverage via `@vitest/coverage-v8`
- **Package manager**: npm (workspaces enabled)

## Project structure

Frontend code is in `frontend/`:

```
frontend/
├── apps/           # Application entry points
│   ├── dashboard/  # Main dashboard app
│   └── public_share/ # Public share viewer app
├── config/         # Webpack configuration
├── core/           # Shared components and utilities (npm workspace)
└── src/            # Source files, styles
```

## Build configuration

Webpack is configured in `frontend/config/webpack.config.cjs` with:

- **Entry points**: `dashboard`, `publicShare`, `vendor`, `blockForm`
- **Output**: Content-hashed JS files (`[name]-[fullhash].js`)
- **CSS**: Extracted via `mini-css-extract-plugin` to `static/css/[name].[contenthash].css`
- **Loaders**: Babel (JSX), Sass/SCSS, CSS, resolve-url-loader
- **Plugins**: ESLint, BundleTracker (for Django integration), MiniCssExtractPlugin

### Build outputs

- **Development**: `web_dev_assets/bundles/` (used when `DEBUG=True`, stats file `webpack-dev-stats.json`)
- **Production**: `polyfile/web_assets/bundles/` (used when `DEBUG=False`, stats file `polyfile/webpack-stats.json`)

Production assets are part of the Python package; see
[Building a distribution](../operations/packaging.md).

### NPM scripts

```json
{
  "watch": "webpack --config config/webpack.config.cjs --mode development --watch --output-path ../web_dev_assets/bundles",
  "build_dev": "webpack --config config/webpack.config.cjs --mode development --output-path ../web_dev_assets/bundles",
  "build": "webpack --config config/webpack.config.cjs --mode production --output-path ../polyfile/web_assets/bundles",
  "test": "vitest",
  "test:coverage": "vitest run --coverage"
}
```

## Upload queue

The SPA uploads files through a singleton queue in
`frontend/apps/dashboard/services/UploadManager.js`:

- Files are uploaded one at a time; a job moves through `queued`, `creating`, `uploading` and
  then `done`, `conflict`, `error` or `canceled`.
- The queue pauses on the first unresolved conflict or error, so the UI shows one actionable
  message at a time. Users can retry network/server failures, replace a conflicting file or
  skip it.
- Progress is byte-weighted across the whole batch (`percent`) and complemented by
  `completedCount`/`totalCount`.
- `cancelAll()` aborts in-flight XHRs, marks pending jobs as canceled and deletes placeholder
  nodes created by the queue.
- Replacing reuses the existing `FsNode`, so its UUID and share links do not change.
- A `beforeunload` listener asks the browser to confirm leaving while `hasPendingWork` is true.

`frontend/apps/dashboard/modals/UploadMonitor.js` renders the UI. `UploadMonitorDocked` is the
fixed bottom-right panel used on desktop (no backdrop); `UploadMonitorModal` reuses the same
header and body inside a standard modal on mobile. The header collapses the body, shows the
overall progress and hosts an actions menu with "Cancel all uploads". The menu is implemented
without Bootstrap JS and uses fixed positioning so the panel or modal cannot clip it.

`frontend/apps/dashboard/modals/Uploader.js` adapts file inputs and captures the target
`parent_id` at selection time. Component and service tests live next to the modules under
`__tests__/`.

## Keyboard shortcuts

Shortcuts are bound with [tinykeys](https://github.com/jamiebuilds/tinykeys) (~1 KB gzipped,
zero dependencies). The library handles modifier matching, ignores typing targets, IME
composition and key repeat; the dashboard adds a guard so no shortcut fires while a modal is
open.

Bindings on the files dashboard (`frontend/apps/dashboard/services/DashboardShortcuts.js`,
installed by `DashboardView`):

- **Ctrl/Cmd+Click** — toggle a row in the selection; **Shift+Click** — range-select from the
  anchored row; **Ctrl+Shift+Click** — add a range. Row clicks pass these modifiers to
  `FsNodeList.selectFsNode()`, which also powers the public share list.
- **Ctrl/Cmd+A** — select every loaded row (the listing is paginated, so "all" means the
  rendered page, not the whole folder).
- **Delete** — open the remove dialog; **Shift+Delete** — open it with the "delete
  permanently" checkbox pre-checked (confirmation is still required, and Cancel is focused so
  a stray Enter cannot confirm).
- **ArrowUp/ArrowDown** — move the keyboard cursor and select the row; **Shift+ArrowUp/Down**
  extend the anchored range. **ArrowLeft** goes to the parent directory, **ArrowRight** and
  **Enter** open the cursor row (files in the image viewer, directories by route).

The cursor is a roving-focus listbox: `FsNodeList` tracks `cursorId`, exactly one row is
tabbable (`tabindex="0"`, defaulting to the first row), and keyboard moves request DOM focus
on the cursor row so it scrolls into view and is announced by screen readers. Clicks, ranges
and optimistic inserts keep the cursor in sync, and clearing the selection clears the cursor.

Printable-letter shortcuts bind both `event.code` and `event.key` forms (e.g. `$mod+KeyA` and
`$mod+a`), so they keep working on non-Latin layouts (Russian "ф") and relocated layouts
(AZERTY).

All modals (`frontend/apps/dashboard/bootstrap/modal.js`) additionally bind:

- **Escape** — close the top-most modal, even while typing in an input.
- **Enter** — submit the modal's form via `requestSubmit()` when focus is on the dialog shell,
  respecting disabled submit buttons; when focus is inside a form control the browser's native
  form handling applies.

Opening a modal moves focus to its `autofocus` field or the dialog shell, and closing restores
the previously focused element. `closeModal()` ignores repeat calls so the backdrop counter
cannot go negative.

## Coding standards

- **Named exports only** - Components must use named exports, not default exports
```js
// Correct
export const FsNodeEmptyDirectoryView = () => { ... };

// Incorrect
export default FsNodeEmptyDirectoryView;
```
- **ESLint compliance** - Run `npx eslint .` in the `frontend/` directory before committing
- **Mithril patterns** - Follow Mithril.js component patterns consistent with existing codebase

## Django integration

Frontend assets are integrated via `django-webpack-loader`. The loader reads stats files specified by `WEBPACK_STATS_FILE` setting and injects bundles into Django templates.
