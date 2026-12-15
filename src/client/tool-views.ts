/**
 * Conversation cards for this plugin's native tools.
 *
 * The Tool layer dispatches every atomic call through the keyed
 * `tool.call.toolview` slot by WIRE tool name (`dsh-client-ui-tool`); a plugin
 * claims the names it owns and renders the row. Unclaimed names fall back to the
 * generic card, so these registrations only make the three Tavily rows read
 * better — they never gate the calls themselves.
 *
 * The cards are self-written: a plugin bundle may not value-import a Harness
 * Client package, so the row is built from plain elements plus the host's
 * `--dsw-alias-*` theme tokens (every class is `.dstav-*`, see `styles.ts`).
 * @module dsh-tavily-search-plugin/client/tool-views
 */

import React from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { TAVILY_SETTINGS_NAMESPACE, TAVILY_TOOL_NAMES } from '../shared.ts'
import type { DisclosureLike, ToolViewBlockLike, ToolViewProps, TranslateLike } from './types.ts'
import { bindTranslate } from './translate.ts'

/** The three cards share one component; this selects its wording. */
export type ToolKind = 'extract' | 'map' | 'crawl'

/** Wire tool name per card, so the two halves cannot drift. */
const WIRE_NAMES: Record<ToolKind, string> = {
  extract: TAVILY_TOOL_NAMES.extract,
  map: TAVILY_TOOL_NAMES.map,
  crawl: TAVILY_TOOL_NAMES.crawl,
}

/** Character cap for the expanded body; a card is a preview, not a transcript. */
const DETAILS_MAX_CHARS = 6000

/**
 * Register one card per tool name.
 * @param ctx - the browser plugin context (a `slots` provider is injected).
 */
export function registerToolViews(ctx: Context): void {
  const t = bindTranslate(ctx)
  for (const kind of Object.keys(WIRE_NAMES) as ToolKind[]) {
    ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
      {
        name: 'tool.call.toolview',
        key: WIRE_NAMES[kind],
        locale: TAVILY_SETTINGS_NAMESPACE,
        // `kind` and `t` ride in here; owner props win the merge, and neither
        // name collides with the stage props the Chat layer supplies.
        inject: () => ({ kind, t }),
      },
      TavilyToolCard,
    ))
  }
}

/**
 * The one-line summary beside the title.
 *
 * Stages: before dispatch the card says so; while running it echoes the input;
 * once settled it reports the counts the tool put in its presentation metadata.
 * A failed call says so and names the stable code when one was recorded.
 * @param kind - which card.
 * @param phase - the call stage.
 * @param block - the call data.
 * @param t - namespace-bound translate.
 * @returns the summary text.
 */
export function summarize(kind: ToolKind, phase: ToolViewProps['phase'], block: ToolViewBlockLike, t: TranslateLike): string {
  if (phase === 'preparing') return t('tool.preparing')
  if (phase === 'start') {
    const input = inputSummary(kind, block)
    return input === undefined ? t('tool.running') : `${t('tool.running')} · ${input}`
  }
  if (block.isError === true) {
    const code = block.error?.code
    return code === undefined ? t('tool.failed') : `${t('tool.failed')} · ${code}`
  }
  const meta = metaOf(block.meta)
  const parts: string[] = []
  if (kind === 'extract') {
    const ok = numberOf(meta?.succeeded)
    const failed = numberOf(meta?.failed)
    if (ok !== undefined || failed !== undefined) {
      // Missing counts read as zero, so a partial response still reports both.
      parts.push(t('tool.summary.results', { ok: ok ?? 0, failed: failed ?? 0 }))
    }
  } else if (kind === 'map') {
    const count = numberOf(meta?.count)
    if (count !== undefined) parts.push(t('tool.summary.urls', { count }))
  } else {
    const pages = numberOf(meta?.pages)
    if (pages !== undefined) parts.push(t('tool.summary.pages', { count: pages }))
  }
  if (meta?.truncated === true) parts.push(t('tool.truncated'))
  if (parts.length === 0) return inputSummary(kind, block) ?? ''
  return parts.join(' · ')
}

/**
 * The expanded body: the tool's rendered text, bounded.
 * @param phase - the call stage.
 * @param block - the call data.
 * @returns the text to show, or `undefined` when there is nothing worth expanding.
 */
export function detailsText(phase: ToolViewProps['phase'], block: ToolViewBlockLike): string | undefined {
  if (phase === 'result') {
    const text = (block.content ?? [])
      .filter(entry => entry.type === 'text' && typeof entry.text === 'string')
      .map(entry => entry.text as string)
      .join('\n\n')
      .trim()
    if (text.length === 0) return undefined
    return text.length > DETAILS_MAX_CHARS ? `${text.slice(0, DETAILS_MAX_CHARS)}…` : text
  }
  // Before the result, the arguments are the only thing to show; while the call
  // is still being prepared `argsRaw` may be absent or partial, which is fine.
  const raw = block.argsRaw
  if (raw === undefined || raw.trim().length === 0) return undefined
  return raw.length > DETAILS_MAX_CHARS ? `${raw.slice(0, DETAILS_MAX_CHARS)}…` : raw
}

/**
 * The input the call carries, for the running stage.
 * @param kind - which card.
 * @param block - the call data.
 * @returns a short description, or `undefined` while nothing has arrived yet.
 */
function inputSummary(kind: ToolKind, block: ToolViewBlockLike): string | undefined {
  if (kind === 'extract') {
    const urls = block.args.value('urls')
    if (Array.isArray(urls)) return `${urls.length} URL${urls.length === 1 ? '' : 's'}`
    return block.args.text('urls')
  }
  return block.args.text('url')
}

/** Read our presentation metadata as a record, or `undefined` for anything else. */
function metaOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** Read a finite number out of metadata. */
function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Props of {@link TavilyToolCard}. */
type CardProps = ToolViewProps & { kind?: ToolKind; t?: TranslateLike }

/**
 * One tool call row: icon, title, summary, disclosure, and the bounded body.
 *
 * Hooks: the Chat layer's own disclosure hook is used when supplied, so the row
 * resets with its Turn and respects the Verbose work-details policy; the local
 * fallback keeps the card renderable in isolation (a story, a test, a host that
 * passed no hook).
 * @param props - owner props from the Chat layer plus this plugin's inject face.
 * @returns the row element.
 */
function TavilyToolCard(props: CardProps): React.ReactElement {
  const kind: ToolKind = props.kind ?? 'extract'
  const t: TranslateLike = props.t ?? ((key: string) => key)
  const [fallbackExpanded, setFallbackExpanded] = React.useState(false)
  const supplied = props.useDisclosure
  const disclosure: DisclosureLike = typeof supplied === 'function'
    ? supplied()
    : {
        expanded: fallbackExpanded,
        setExpanded: setFallbackExpanded,
        toggle: () => setFallbackExpanded(current => !current),
      }

  const summary = summarize(kind, props.phase, props.block, t)
  const details = detailsText(props.phase, props.block)
  const failed = props.block.isError === true

  return React.createElement(
    'div',
    { className: 'dstav-tool', 'data-tool': props.toolName, 'data-phase': props.phase },
    React.createElement(
      'button',
      {
        type: 'button',
        className: 'dstav-tool-head',
        'aria-expanded': disclosure.expanded,
        // The visible text is the summary, which does not say what the button
        // does; the label states the action and follows the state.
        'aria-label': disclosure.expanded ? t('tool.hideDetails') : t('tool.showDetails'),
        // Expanding is only meaningful when there is a body to show.
        disabled: details === undefined,
        onClick: disclosure.toggle,
      },
      glyph(kind),
      React.createElement('span', { className: 'dstav-tool-title' }, t(`tool.${kind}.title`)),
      summary.length === 0 ? null : React.createElement('span', { className: 'dstav-tool-summary' }, summary),
      failed
        ? React.createElement('span', { className: 'dstav-badge dstav-badge-warning' }, t('tool.failed'))
        : null,
      details === undefined ? null : chevron(disclosure.expanded),
    ),
    disclosure.expanded && details !== undefined
      ? React.createElement(
        'div',
        { className: 'dstav-tool-body' },
        React.createElement('pre', { className: 'dstav-tool-text' }, details),
      )
      : null,
  )
}

/**
 * The row glyph: one activity mark per tool, drawn inline.
 *
 * Inline SVG rather than an icon file: the card must not fetch a resource, and a
 * `currentColor` stroke follows the theme without a second asset.
 * @param kind - which glyph.
 * @returns the icon element.
 */
function glyph(kind: ToolKind): React.ReactElement {
  const common = {
    className: 'dstav-tool-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 14 14',
    fill: 'none',
    xmlns: 'http://www.w3.org/2000/svg',
    'aria-hidden': true,
  } as const
  if (kind === 'extract') {
    return React.createElement(
      'svg',
      common,
      React.createElement('circle', { cx: 6, cy: 6, r: 4.2, stroke: 'currentColor', strokeWidth: 1.4 }),
      React.createElement('path', { d: 'M9.2 9.2L12.2 12.2', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
    )
  }
  if (kind === 'map') {
    return React.createElement(
      'svg',
      common,
      React.createElement('path', { d: 'M2 3.4h10M2 7h10M2 10.6h10', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
      React.createElement('circle', { cx: 2, cy: 3.4, r: 1, fill: 'currentColor' }),
      React.createElement('circle', { cx: 2, cy: 10.6, r: 1, fill: 'currentColor' }),
    )
  }
  return React.createElement(
    'svg',
    common,
    React.createElement('path', { d: 'M4 2.2v3.2M4 5.4c0 2 1.6 2.6 3 3s3 .9 3 2.9M10 11.3v1.4', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
    React.createElement('circle', { cx: 4, cy: 1.6, r: 1.1, fill: 'currentColor' }),
    React.createElement('circle', { cx: 10, cy: 12.6, r: 1.1, fill: 'currentColor' }),
  )
}

/**
 * The disclosure chevron.
 * @param expanded - whether the body is open.
 * @returns the chevron element.
 */
function chevron(expanded: boolean): React.ReactElement {
  return React.createElement(
    'svg',
    {
      className: expanded ? 'dstav-tool-chevron dstav-tool-chevron-open' : 'dstav-tool-chevron',
      width: 12,
      height: 12,
      viewBox: '0 0 12 12',
      fill: 'none',
      xmlns: 'http://www.w3.org/2000/svg',
      'aria-hidden': true,
    },
    React.createElement('path', {
      d: 'M3 4.5L6 7.5L9 4.5',
      stroke: 'currentColor',
      strokeWidth: 1.4,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }),
  )
}
