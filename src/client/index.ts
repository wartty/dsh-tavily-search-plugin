/**
 * dsh-tavily-search-plugin — client half entry.
 *
 * Responsibilities:
 * - register this plugin's dictionaries with the Client locale service
 * - inject the card stylesheet (one `<style data-plugin>` tag) once per page
 * - register the Tavily config item with the Plugin Manager (`plugins.item`)
 *
 * Declares every client service the page binds, so the browser cordis instance
 * parks this plugin until each provider is mounted (the list mirrors the shipped
 * `dsh-client-ui-settings-web-search` page, which does the same job for the
 * in-box provider). `locale` is in the list because the card's copy must be
 * resolvable before the first render: a slot entry that declares a locale
 * namespace fails loud without an installed locale face.
 *
 * No `@deepseek-ai/dsh-client-*` value import — see `types.ts` for the
 * minimal-surface approach that keeps the bundle standalone.
 * @module dsh-tavily-search-plugin/client
 */

import type { Context } from '@deepseek-ai/cordis'
import { TAVILY_SETTINGS_NAMESPACE } from '../shared.ts'
import { registerConfigCard } from './config-card.ts'
import { registerToolViews } from './tool-views.ts'
import { en, zh } from './locales.ts'
import { injectStyles } from './styles.ts'

/**
 * Required client services (cordis fiber inject): the slot seat the page
 * registers into (`slots`), the per-entry config forms it edits (`configForms`),
 * the Client locale service carrying the card's copy (`locale`), and the remote
 * surface carrying both the credential domain and its invalidation events
 * (`remote`, `remote:credentials`).
 *
 * The associated child key is `remote:credentials` (DSH 0.4.0, cordis 4.3): a
 * colon joins associated service keys in `inject`/`ctx.get`, while JavaScript
 * property access such as `ctx.remote.credentials` stays dotted.
 */
export const inject = ['slots', 'locale', 'configForms', 'remote', 'remote:credentials']

/** Register the dictionaries, mount the stylesheet once, register the page and the tool cards. */
export function apply(ctx: Context): void {
  // Both tables land in ONE call so a language can never be half-installed, and
  // the effect's disposer removes exactly this call's entries — an HMR reload
  // (unload → apply) re-registers the namespace without tripping the runtime's
  // duplicate occupant guard. The minimal surface types the return as `unknown`,
  // so the disposer shape is narrowed at this one boundary.
  ctx.effect(
    () => ctx.locale.register(TAVILY_SETTINGS_NAMESPACE, { en, zh }) as () => void,
    'tavily: dictionaries',
  )
  injectStyles()
  // Tool cards are registered independently of the settings surface: a profile
  // that mounts this bundle without `configForms` still gets conversation cards,
  // and a disabled config page must not take them down with it.
  registerToolViews(ctx)
  registerConfigCard(ctx)
}
