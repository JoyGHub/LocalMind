# LocalMind — UI/UX Improvements

This document catalogs concrete, component-grounded UI/UX, accessibility, layout, and interaction improvements across LocalMind's StencilJS frontend (`src/`). Each item includes exact file paths, line numbers, current behavior, and implementation steps so another agent can build it directly.

---

## Table of Contents

1. [Accessibility & Keyboard Navigation](#1-accessibility--keyboard-navigation)
2. [Responsive & Mobile Layout](#2-responsive--mobile-layout)
3. [Appearance, Theming & Offline Polish](#3-appearance-theming--offline-polish)
4. [Chat & Message Interaction UX](#4-chat--message-interaction-ux)
5. [Sidebar, History, Projects & Memories UX](#5-sidebar-history-projects--memories-ux)
6. [Settings & Models Management UX](#6-settings--models-management-ux)

---

## 1. Accessibility & Keyboard Navigation

### UX-01: Consistent `Escape` to Close, ARIA Roles, & Backdrop Drag Protection Across All Modals
- **Affected Files:**
  - `src/components/localmind-settings/localmind-settings.tsx` (line 183)
  - `src/components/localmind-models/localmind-models.tsx` (line 171)
  - `src/components/localmind-listen-card/localmind-listen-card.tsx`
  - `src/components/localmind-message-share-card/localmind-message-share-card.tsx`
  - `src/components/localmind-project-sources-modal/localmind-project-sources-modal.tsx`
  - `src/components/localmind-about-modal/localmind-about-modal.tsx`
  - `src/components/localmind-fullscreen-image/localmind-fullscreen-image.tsx`
  - `src/components/localmind-fullscreen-diagram/localmind-fullscreen-diagram.tsx`
  - `src/components/localmind-delete-modal/localmind-delete-modal.tsx:93`
  - `src/components/localmind-rename-modal/localmind-rename-modal.tsx:130`
- **Current Problems:**
  1. Eight modals cannot be closed by pressing `Escape`.
  2. `localmind-delete-modal` and `localmind-rename-modal` attach `onKeyDown` to `.modal-card`/`<sl-input>` instead of `document` while open, so `Escape` fails when focus is elsewhere.
  3. Seven modals lack `role="dialog" aria-modal="true"` and `aria-labelledby`.
  4. `localmind-settings.tsx:183` and `localmind-models.tsx:171` close on backdrop `onClick`: selecting text inside the modal and releasing the mouse over the backdrop closes the modal and discards unsaved edits.
  5. `<sl-icon-button>` elements in `localmind-settings.tsx:86` and `localmind-model-table.tsx:90` lack accessible `label` attributes.
- **How to Implement:**
  1. Add a shared modal keyboard/backdrop helper (e.g., `src/utils/modal-helpers.ts`) or `@Listen('keydown', { target: 'document' })` that closes the topmost open modal on `Escape`.
  2. Replace backdrop `onClick` with `onMouseDown` tracking (`backdropMouseDown = e.target === e.currentTarget`) and only close in `onMouseUp` / `onClick` if both down and up occurred on the backdrop.
  3. Add `role="dialog" aria-modal="true"` and `aria-labelledby` to every modal card, and add descriptive `label` attributes to all `<sl-icon-button>` controls.

### UX-02: Keyboard-Accessible History Items, Project Chats, Settings Tabs, & Collapsed Sidebar Tooltips
- **Affected Files:**
  - `src/components/localmind-history/localmind-history.tsx:136` (`.conversation`)
  - `src/components/localmind-project-view/localmind-project-view.tsx:131` (`.project-chat`)
  - `src/components/localmind-settings/localmind-setting-tab/localmind-setting-tab.tsx:16` (`.tab-container`)
  - `src/components/localmind-sidebar/localmind-sidebar.tsx:108-167`
- **Current Problems:** Clickable `<div>`s cannot be focused via `Tab` or activated with `Enter`/`Space`; collapsed icon-only sidebar buttons have no `<sl-tooltip>` labels.
- **How to Implement:**
  1. Convert `.conversation` and `.project-chat` interactive rows to semantic `<button type="button">` (or add `tabIndex={0}`, `role="button"`, and `Enter`/`Space` key handlers while keeping action menus separate).
  2. Convert `localmind-setting-tab`'s `.tab-container` to `<button type="button" role="tab" aria-selected={String(this.active)}>`, and wrap the tab list in `role="tablist"`.
  3. Wrap collapsed sidebar icon buttons in `<sl-tooltip content="..." placement="right" disabled={!this.collapsed}>`.

### UX-03: Touch & Keyboard Access to Message Action Bar
- **Affected Files:**
  - `src/components/localmind-message/localmind-message.tsx:601`
  - `src/components/localmind-message/localmind-message.css`
- **Current Problems:** `localmind-message-actions` only becomes visible on mouse hover (`visible={this.isHovered}`), making Copy, Share, Listen, Stats, and Retry invisible on touch screens and unreachable for keyboard users. Also, actions are gated on `this.message.content`, hiding them on image-only or diagram-only assistant messages.
- **How to Implement:**
  1. Show `localmind-message-actions` on `:hover`, `:focus-within`, and always on coarse-pointer (`@media (hover: none)`) devices (or keep the latest assistant message's action bar subtly visible).
  2. Render `localmind-message-actions` whenever `this.message.content || this.message.attachment || this.message.diagram` is present.

---

## 2. Responsive & Mobile Layout

### UX-04: Collapsible Drawer Sidebar & Fluid Chat Column Below 900px
- **Affected Files:**
  - `src/components/localmind-app/localmind-app.css:11-31`
  - `src/components/localmind-sidebar/localmind-sidebar.css`
- **Current Problem:** `localmind-sidebar` is hardcoded to `width: 350px; flex: 0 0 350px;` and `main` to `width: 860px;` with no responsive breakpoints. On narrow windows or tablets (<900px), the sidebar crowds out the chat viewport and causes horizontal overflow.
- **How to Implement:**
  1. Change `main` to `width: min(860px, 100%); padding-inline: 16px;` so the chat column shrinks gracefully.
  2. Add `@media (max-width: 900px)` rules turning `localmind-sidebar` into a slide-over overlay drawer (`position: fixed; inset: 0 auto 0 0; z-index: 100;`) with a translucent backdrop when expanded, and default to collapsed on narrow viewports.

---

## 3. Appearance, Theming & Offline Polish

### UX-05: Wire Up Dark Mode, System Theme, & Accent Color
- **Affected Files:**
  - `src/global/app.css` (currently 0 bytes)
  - `src/index.html:35` (hardcoded `class="sl-theme-light"`)
  - `src/services/settings.service.ts`
  - `src/components/localmind-settings/localmind-settings-appearance/localmind-settings-appearance.tsx`
- **Current Problem:** Users can select Light/Dark/System theme and an Accent Color in Appearance Settings, and values are saved to `localStorage`, but nothing in the app reads them—the UI stays permanently light-themed with hardcoded hex colors.
- **How to Implement:**
  1. Define semantic CSS tokens in `src/global/app.css` (`--lm-bg`, `--lm-surface`, `--lm-surface-elevated`, `--lm-border`, `--lm-text`, `--lm-text-muted`, `--lm-accent`) for both `.sl-theme-light` and `.sl-theme-dark`, and map `--lm-accent` onto Shoelace `--sl-color-primary-*` variables.
  2. In `SettingsService`, apply `sl-theme-dark` vs `sl-theme-light` on `document.documentElement`/`document.body` (listening to `window.matchMedia('(prefers-color-scheme: dark)')` when set to `system`) and set `--lm-accent` on load and whenever settings change.
  3. Migrate hardcoded light-mode hex values (`#ffffff`, `#f4f4f5`, `#111827`, etc.) in component CSS files to these CSS custom properties, and swap local `highlight.js` light/dark stylesheets + Mermaid theme (`default` vs `dark`).

### UX-06: Eliminate External CDN Dependencies for Offline Reliability
- **Affected Files:** `src/global/app.ts:30`, `src/index.html:9,12,17-18`, `src/components/localmind-message/localmind-message.css:1`, `stencil.config.ts`
- **Current Problem:** Icons (`jsdelivr`), syntax highlighting (`cdnjs`), Shoelace CSS, KaTeX CSS, and fonts fail to load when offline or behind a firewall.
- **How to Implement:** Copy `highlight.js` theme CSS, Shoelace theme CSS, and KaTeX CSS/fonts into `www/assets/` via `stencil.config.ts`, set `setBasePath('/assets/shoelace')`, and replace `@import url('https://cdnjs...')` with a local asset path.

---

## 4. Chat & Message Interaction UX

### UX-07: Replace Localhost Share Modal with Practical Local Export Actions
- **Affected File:** `src/components/localmind-message-share-card/localmind-message-share-card.tsx:44`
- **Current Problem:** Generates `http://localhost:3333/#message-<id>` for a QR code and social share links (X, LinkedIn, Reddit, Facebook, Discord), which are broken/useless for a local-first app.
- **How to Implement:** Redesign `localmind-message-share-card` around local-first actions:
  - **Copy as Markdown** (raw `message.content`)
  - **Copy as Plain Text** (markdown stripped)
  - **Download `.md`** / **Download `.txt`**
  - Optional **Copy / Save as Styled Card PNG** (using existing canvas/html2canvas capabilities).

### UX-08: Composer Dictation `Escape` Cancel & Fullscreen Viewer Zoom Controls
- **`src/components/localmind-composer/localmind-composer.tsx:186`**: Bind `Escape` while `this.isListening` is true to call `this.handleCancelRecording()`.
- **`src/components/localmind-fullscreen-image/localmind-fullscreen-image.tsx` & `localmind-fullscreen-diagram.tsx`**: Add a minimal floating control bar (`-`, `100%` / Reset, `+`, Download, Close) and double-click-to-reset zoom, powered by the shared `pan-zoom-controller.ts`.

### UX-09: Smarter Auto-Scroll & "Jump to Bottom" Pill
- **Affected Files:** `src/services/chat.service.ts` (scroll logic) & `src/components/localmind-app/localmind-app.tsx`
- **Current Problem:** Streaming messages either fight the user when scrolling up to read earlier content or leave the user manually scrolling back down.
- **How to Implement:** Track `isNearBottom` (`scrollHeight - scrollTop - clientHeight < 80`) on the chat scroll container. Pause auto-scroll when the user scrolls up, and show a floating circular `<sl-icon-button name="arrow-down">` pill above the composer that smoothly scrolls to the bottom and resumes auto-scroll.

---

## 5. Sidebar, History, Projects & Memories UX

### UX-10: Conversation Search, Date Grouping, & Empty State in `localmind-history`
- **Affected File:** `src/components/localmind-history/localmind-history.tsx`
- **Current Problem:** Flat list with no search filter, no date grouping, and a blank area when 0 conversations exist.
- **How to Implement:**
  1. Add a compact `<sl-input size="small" clearable placeholder="Search chats...">` above the list (bound via `sl-input`/`sl-clear` ref) filtering by title (and optionally querying `db.messages` for full-text search).
  2. Group conversations under sticky headers: **Today**, **Yesterday**, **Previous 7 Days**, **Previous 30 Days**, **Older**.
  3. Render a clean empty state (*"No conversations yet"* or *"No matching chats"*).

### UX-11: Memories Management Polish (No `window.confirm`, Add/Edit/Search)
- **Affected File:** `src/components/localmind-settings/localmind-settings-memories/localmind-settings-memories.tsx:74`
- **Current Problem:** Uses blocking browser `window.confirm()` to clear memories; users cannot search, manually add, or inline-edit saved memories.
- **How to Implement:**
  1. Replace `window.confirm()` with an inline two-step confirmation button (matching `localmind-settings-image-gen`) or `<sl-dialog>`.
  2. Add a search `<sl-input>`, an *"Add memory"* input row calling `memoryService.addMemory(...)`, and inline edit support calling `memoryService.updateMemory(...)`.

### UX-12: Project Sources Editor Cancel Button
- **Affected File:** `src/components/localmind-project-sources-modal/localmind-project-sources-modal.tsx:214-258`
- **Current Problem:** Once editing a project source, there is no Cancel button—users must close the entire modal to abort edits.
- **How to Implement:** Add a `<sl-button variant="default" onClick={() => this.cancelEdit()}>Cancel</sl-button>` next to the Save button that resets `editingSourceId` and draft fields.

---

## 6. Settings & Models Management UX

### UX-13: Fix Clipped Model Row Dropdown & Remove Dead Disabled Menu Items
- **Affected File:** `src/components/localmind-models/localmind-model-table.tsx:89`
- **Current Problem:** `<sl-dropdown>` lacks `hoist`, so the last row's action menu clips inside the scrollable table container. The menu also displays 3 permanently disabled placeholder items (*View Details*, *Run in Playground*, *Export*).
- **How to Implement:** Add `hoist` to `<sl-dropdown>` and remove the 3 non-functional placeholder items (or implement *View Details* to open the existing Modelfile/metadata viewer).

### UX-14: Unsaved Changes Indicator in Settings Modal
- **Affected File:** `src/components/localmind-settings/localmind-settings.tsx`
- **Current Problem:** Switching tabs or closing the Settings modal does not clearly indicate whether there are unsaved changes, and `handleSave` omits `localmind-settings-web-search`.
- **How to Implement:** Track `hasUnsavedChanges` across settings tabs, highlight the Save button (or prompt before discarding on close), and ensure every tab's `commitCurrentValues()` is invoked on Save.
