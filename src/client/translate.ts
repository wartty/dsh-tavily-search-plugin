/**
 * Copy resolution for the browser half.
 *
 * The Client locale runtime interpolates the params of `t(key, params)` itself,
 * but the second argument is the one part of that seat no runtime check covers,
 * and a raw `{tool}` reaching a card would be a visible defect. Both the settings
 * card and the tool cards therefore bind their namespace through here, so every
 * call site just calls `t(key, params)` and gets a substituted string.
 * @module dsh-tavily-search-plugin/client/translate
 */

import type { Context } from '@deepseek-ai/cordis'
import { TAVILY_SETTINGS_NAMESPACE } from '../shared.ts'
import type { TranslateLike } from './types.ts'

/**
 * Substitute `{name}` placeholders in one template.
 *
 * Substituting a second time is safe: our params are constants (namespace,
 * credential ref, counts, URLs), never text that could itself contain braces.
 * @param text - dictionary template, already interpolated or still raw.
 * @param params - placeholder values; absent means nothing to substitute.
 * @returns the text with every KNOWN placeholder replaced.
 */
export function interpolate(text: string, params?: Record<string, unknown>): string {
  if (params === undefined) return text
  return text.replace(/\{(\w+)\}/g, (placeholder, name: string) => (
    Object.hasOwn(params, name) ? String(params[name]) : placeholder
  ))
}

/**
 * Bind this plugin's namespace to a translate function, keeping the `{name}`
 * fallback at the same seam.
 * @param ctx - the browser plugin context (a `locale` provider is injected).
 * @returns the namespace-bound translate function.
 */
export function bindTranslate(ctx: Context): TranslateLike {
  const bound = ctx.locale.bind(TAVILY_SETTINGS_NAMESPACE)
  return (key, params) => interpolate(bound(key, params), params)
}
