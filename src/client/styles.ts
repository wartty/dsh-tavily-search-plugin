/**
 * One-shot CSS injection for the client half.
 *
 * Every `dstav-*` class lives in one `<style data-plugin data-plugin-css>` tag.
 * The tag is claimed by MODULE id (the package name in the tsdown client
 * banner), not by the settings namespace: client-modules attributes a stylesheet
 * by `data-plugin`, and the HMR unloader removes this bundle's tags by the same
 * id — a namespace-shaped value would be neither claimable nor removable, so
 * every rebuild would stack another copy of these rules.
 *
 * Colours go through theme variables (`--dsw-alias-*`, defined in
 * `packages/client/ui-theme/src/styles/design-platform.css`) so the card follows
 * the user's light/dark theme automatically. Token names are worth verifying
 * against that file: an undefined variable makes its declaration silently inert.
 * @module dsh-tavily-search-plugin/client/styles
 */

/** Module id this bundle registers under (`window.__ModuleLoader__.load`). */
const CLIENT_MODULE_ID = 'dsh-tavily-search-plugin'

/** Stylesheet tag id, mirroring how the built-in client bundles mark their own. */
const STYLE_TAG_ID = `${CLIENT_MODULE_ID}/card.css`

/** The card's stylesheet. */
const CARD_CSS = `
.dstav-card {
  list-style: none;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-3);
  transition: border-color .16s, background .16s;
  margin: 0;
  padding: 0;
}
.dstav-card:hover { border-color: var(--dsw-alias-label-dimmed); }
/* The form body renders directly on the manager's detail page (no collapsible
   header since 0.2.2 — the page already shows the plugin's name and summary). */
.dstav-body {
  padding: 0;
  display: flex; flex-direction: column; gap: 6px;
}
.dstav-read-only {
  color: var(--dsw-alias-label-tertiary);
  margin: 0; padding-top: 12px;
  font-size: 12px; line-height: 1.5;
}
/* The same note inside a field row: the column's own gap spaces it, so it must not
   carry the card-level note's top padding. */
.dstav-key-note { padding-top: 0; }
/* ---- The API-key list: settings list (apiKeyEnvs) + per-row literals ---- */
.dstav-keys {
  display: flex; flex-direction: column; gap: 8px;
  padding: 12px 0;
}
/* The panel replaces the first field row, so it owes the row below it the
   separator that the field-adjacent rule would otherwise supply. */
.dstav-keys + .dstav-field { border-top: 1px solid var(--dsw-alias-border-l2); }
.dstav-keys-head {
  align-items: center; gap: 8px;
  display: flex;
}
.dstav-keys-title {
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  flex: 1;
  font-size: 13px; font-weight: 500; line-height: 1.5;
}
.dstav-keys-add {
  font: inherit; color: var(--dsw-alias-label-secondary);
  background: 0 0; cursor: pointer;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px;
  padding: 4px 10px; font-size: 12px; line-height: 1.5;
}
.dstav-keys-add:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-label-dimmed);
}
.dstav-keys-add:disabled { cursor: default; opacity: .5; }
.dstav-keyrow {
  display: flex; flex-direction: column; gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
}
.dstav-keyrow-head { align-items: center; gap: 8px; display: flex; }
.dstav-keyrow-label {
  color: var(--dsw-alias-label-secondary);
  min-width: 0;
  font-size: 12px; font-weight: 500; line-height: 1.5;
}
.dstav-keyrow-head .dstav-keyrow-label { flex: 1; }
.dstav-keyrow-remove {
  font: inherit; color: var(--dsw-alias-label-secondary);
  background: 0 0; cursor: pointer;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px;
  padding: 2px 10px; font-size: 12px; line-height: 1.5;
}
.dstav-keyrow-remove:hover:not(:disabled) {
  color: var(--dsw-alias-state-error-primary);
  border-color: var(--dsw-alias-state-error-primary);
}
.dstav-keyrow-remove:disabled { cursor: default; opacity: .5; }
/* The one-line row the Plugin Manager shows inside its plugin list. */
.dstav-summary {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px; line-height: 1.5;
}
.dstav-footer {
  display: flex; align-items: center; justify-content: flex-end; gap: 8px;
  padding-top: 12px;
}
.dstav-failed {
  color: var(--dsw-alias-state-error-primary);
  margin: 0; flex: 1;
  font-size: 12px; line-height: 1.5;
}
.dstav-discard {
  font: inherit; color: var(--dsw-alias-label-secondary);
  background: 0 0; cursor: pointer;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px;
  padding: 6px 12px; font-size: 13px; line-height: 1.5;
}
.dstav-discard:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-label-dimmed);
}
.dstav-discard:disabled { cursor: default; opacity: .5; }
.dstav-save {
  font: inherit; color: var(--dsw-alias-bg-layer-1);
  background: var(--dsw-alias-label-primary);
  cursor: pointer;
  border: 0; border-radius: 8px;
  padding: 6px 14px; font-size: 13px; font-weight: 500; line-height: 1.5;
}
.dstav-save:hover:not(:disabled) { filter: brightness(1.08); }
.dstav-save:disabled { cursor: default; opacity: .5; }
.dstav-field {
  flex-direction: column; gap: 6px;
  padding: 12px 0;
  display: flex;
}
.dstav-field + .dstav-field {
  border-top: 1px solid var(--dsw-alias-border-l2);
}
.dstav-field-head {
  align-items: center; gap: 8px;
  display: flex;
}
.dstav-label {
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  flex: 1;
  font-size: 13px; font-weight: 500; line-height: 1.5;
}
.dstav-badges {
  align-items: center; gap: 8px;
  display: inline-flex;
}
/* Capsule geometry and tones copied from the host's Tag primitive
   (dsh-client-ui-primitives/lib/Tag.module.css) under our own class prefix: a
   plugin may not import that package, so the palette is reproduced with the very
   same --dsw-alias-* tokens. The previous single "prominent" style used
   bg-module-platform, which is the primitive's NEUTRAL tone — i.e. the faintest
   chip it ships, which is why it read as grey. */
.dstav-badge {
  display: inline-flex; align-items: center;
  white-space: nowrap;
  border-radius: 999px;
  padding: 1px 8px;
  font-size: 11px; font-weight: 500; line-height: 17px;
}
.dstav-badge-success {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent);
  color: var(--dsw-alias-state-success-primary);
}
.dstav-badge-info {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);
  color: var(--dsw-alias-state-business-primary);
}
.dstav-badge-warning {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent);
  color: var(--dsw-alias-state-warn-primary);
}
.dstav-badge-outline {
  border: .5px solid var(--dsw-alias-border-l4);
  color: var(--dsw-alias-label-tertiary);
}
.dstav-badge-quiet { color: var(--dsw-alias-label-tertiary); }
.dstav-badge-neutral {
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
}
.dstav-reset {
  font: inherit;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  background: 0 0; border: none;
  padding: 0;
  font-size: 12px; line-height: 1.5;
}
.dstav-reset:hover:not(:disabled) { color: var(--dsw-alias-label-primary); }
.dstav-reset:disabled { cursor: default; opacity: .5; }
.dstav-input {
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-3);
  height: 34px;
  font: inherit;
  color: var(--dsw-alias-label-primary);
  border-radius: 8px;
  padding: 0 12px;
  font-size: 13px; line-height: 1.5;
}
.dstav-input:focus-visible {
  border-color: var(--dsw-alias-brand-primary);
  outline: none;
}
.dstav-input:disabled {
  color: var(--dsw-alias-label-tertiary);
  cursor: default;
}
.dstav-input-invalid {
  border-color: var(--dsw-alias-state-error-primary);
}
.dstav-invalid {
  color: var(--dsw-alias-state-error-primary);
  margin: 0;
  font-size: 12px; line-height: 1.5;
}
.dstav-hint {
  color: var(--dsw-alias-label-tertiary);
  margin: 0;
  font-size: 12px; line-height: 1.5;
}
.dstav-status {
  display: flex; flex-direction: column; gap: 4px;
  padding: 14px 16px;
}
.dstav-status-title {
  color: var(--dsw-alias-label-primary);
  margin: 0;
  font-size: 13px; font-weight: 500; line-height: 1.5;
}
.dstav-status-body {
  color: var(--dsw-alias-label-secondary);
  margin: 0;
  font-size: 12px; line-height: 1.6;
}
.dstav-checkbox {
  width: 16px; height: 16px;
  accent-color: var(--dsw-alias-brand-primary);
  cursor: pointer;
}
.dstav-checkbox:disabled { cursor: default; opacity: .5; }
.dstav-mcp-panel {
  display: flex; flex-direction: column; gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
}
.dstav-mcp-title {
  color: var(--dsw-alias-label-primary);
  margin: 0;
  font-size: 12px; font-weight: 500; line-height: 1.5;
}
.dstav-mcp-snippet {
  margin: 0;
  padding: 10px 12px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 6px;
  color: var(--dsw-alias-label-secondary);
  font-family: 'SF Mono', 'JetBrains Mono', 'Fira Code', Consolas, 'Liberation Mono',
    Menlo, Courier, 'PingFang SC', 'Microsoft YaHei', monospace;
  font-size: 11px; line-height: 1.5;
  overflow-x: auto;
  white-space: pre;
}
.dstav-mcp-actions {
  display: flex; gap: 8px; align-items: center;
}
.dstav-mcp-yes, .dstav-mcp-no, .dstav-mcp-copy, .dstav-mcp-back {
  padding: 6px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px; font-weight: 500; line-height: 1.5;
  cursor: pointer;
}
.dstav-mcp-yes:hover, .dstav-mcp-no:hover, .dstav-mcp-copy:hover, .dstav-mcp-back:hover {
  border-color: var(--dsw-alias-brand-primary);
}
.dstav-mcp-note {
  color: var(--dsw-alias-label-tertiary);
  margin: 0;
  font-size: 11px; line-height: 1.5;
}
/* ---- Conversation cards for tavily_extract / tavily_map / tavily_crawl ---- */
.dstav-tool {
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-3);
  margin: 4px 0;
  overflow: hidden;
}
.dstav-tool-head {
  width: 100%; appearance: none; border: 0; background: none; font: inherit;
  color: inherit; text-align: left;
  display: flex; align-items: center; gap: 8px;
  padding: 8px 10px;
}
.dstav-tool-head:not(:disabled) { cursor: pointer; }
.dstav-tool-head:not(:disabled):hover { background: var(--dsw-alias-bg-layer-2); }
.dstav-tool-icon { color: var(--dsw-alias-label-secondary); flex-shrink: 0; }
.dstav-tool-title { color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 500; white-space: nowrap; }
.dstav-tool-summary {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px; min-width: 0; flex: 1;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.dstav-tool-chevron {
  color: var(--dsw-alias-label-tertiary);
  flex-shrink: 0; transition: transform .16s;
}
.dstav-tool-chevron-open { transform: rotate(180deg); }
.dstav-tool-body {
  border-top: 1px solid var(--dsw-alias-border-l2);
  padding: 8px 10px 10px;
}
.dstav-tool-text {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px; line-height: 1.5;
  white-space: pre-wrap; word-break: break-word;
  max-height: 320px; overflow: auto;
}

`

/**
 * Inject the card's stylesheet once per document.
 *
 * The guard is a DOM lookup rather than a module-level boolean: a re-materialized
 * bundle starts with fresh module state, so a boolean would let every client
 * rebuild append another copy.
 */
export function injectStyles(): void {
  if (typeof document === 'undefined') return
  if (document.querySelector(`style[data-plugin-css="${STYLE_TAG_ID}"]`) !== null) return
  const tag = document.createElement('style')
  tag.dataset.plugin = CLIENT_MODULE_ID
  tag.dataset.pluginCss = STYLE_TAG_ID
  tag.textContent = CARD_CSS
  document.head.appendChild(tag)
}
