/**
 * The Tavily configuration card — VIEW half of the client.
 *
 * DSH 0.2.0 moved plugin configuration to per-ENTRY forms: `ctx.configForms`
 * hands out a form keyed by the profile entry id, and the Plugin Manager renders
 * every `plugins.item` entry twice — a `view: 'summary'` line inside its plugin
 * list and the full `view: 'page'` panel. This module claims that item and
 * renders both views. Field specs, draft rules and the staged-write controller
 * live in `./card-model.ts`, which is React-free and driven directly by
 * `pnpm test`; this module only renders what it reports and routes events back.
 *
 * State matrix (the card renders in every state, it never silently vanishes):
 * - `status === 'loading'`: the host has not answered yet.
 * - `status === 'unavailable'`: the entry is not served, or the connection holds
 *   configuration in memory (a non-loopback page).
 * - `status === 'ready'`: the editable form.
 *
 * USER-VISIBLE COPY is never inlined here: every string resolves through the
 * Client locale service (`ctx.locale.bind(namespace)`), whose dictionaries are
 * registered by `src/client/index.ts` — the official rule is "route visible UI
 * text through the Client locale service". The bound `t` is passed to the
 * components as a PROP, never held in a module global: the card stays pure with
 * respect to its inputs, and the reference is stable for the registration's
 * lifetime (the runtime returns one function per namespace).
 * @module dsh-tavily-search-plugin/client/config-card
 */

import React from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { TAVILY_SETTINGS_NAMESPACE } from '../shared.ts'
import { booleanText, CardForm, FIELDS } from './card-model.ts'
import type { CardShell, CopyKey, FieldSpec, KeyRowState } from './card-model.ts'
import type { ConfigFormsLike, RemoteLike, TranslateLike } from './types.ts'
import { bindTranslate } from './translate.ts'

/**
 * Register the Tavily config page with the Plugin Manager.
 *
 * The services are declared in this bundle's `inject` (see `src/client/index.ts`),
 * so they are mounted by the time this runs; the absent-services branch only
 * guards a profile that mounts this bundle without the settings surface — a card
 * that cannot edit anything is worth less than a diagnostic line.
 * @param ctx - the browser plugin context.
 */
export function registerConfigCard(ctx: Context): void {
  // `configForms` is 0.2.0's replacement for the removed settings scope: one form
  // per profile ENTRY id — the same key this plugin declares in `shared.ts`.
  const forms = ctx.get('configForms') as ConfigFormsLike | undefined
  // The credential plane rides the remote surface (`remote.credentials`), NOT
  // `connection`: the connection handle carries transport state only.
  const remote = ctx.get('remote') as RemoteLike | undefined

  if (forms === undefined || remote === undefined) {
    ctx.logger.warn(
      `[${TAVILY_SETTINGS_NAMESPACE}] configForms/remote missing; the config page cannot mount`,
    )
    return
  }

  const form = new CardForm(forms.get(TAVILY_SETTINGS_NAMESPACE), remote)
  // The form owns two subscriptions; tie their release to this plugin's fiber so
  // an HMR reload or unload cannot leave a stale instance publishing into
  // unmounted components.
  ctx.effect(() => () => form.dispose(), 'tavily: config form subscription')

  // One bound translate for this registration; the runtime hands out a stable
  // function per namespace, so passing it through the inject faces keeps the
  // memoization of every consumer intact.
  const t = bindTranslate(ctx)

  // The controller rides in as `card`, NOT as `form`: the host renderer merges
  // an entry's props as `...injected, ...slotInjected.props, ...ownerProps`, and
  // `plugins.item` owner props are `PluginConfigViewProps` — whose `form` key is
  // the HOST's `{state, mutate}` handle. Owner wins, so an injected `form` would
  // be replaced by that handle, `form.subscribe(...)` would throw, and the slot
  // error boundary would abdicate this entry for the rest of the page load.
  // `view` is the one name we DO want the owner to win: the manager passes the
  // real view for its list row and panel.

  // DSH 0.2.2 owns plugin configuration end to end: the Plugin Manager (available
  // in standard mode) renders the detail page and hands the entry a `page` view —
  // and the built-in web-search companion package was DELETED rather than kept,
  // with the read-only inventory taking over the old Settings section. Registering
  // into `settings.plugins.tab` there would resurface a config page the spec now
  // assigns to the manager, so this bundle claims ONLY the manager's item. The
  // claim still sits behind `whileServed`, so disabling or uninstalling the entry
  // leaves no dead row behind.
  ctx.effect(() => forms.whileServed([TAVILY_SETTINGS_NAMESPACE], () => ctx.slots.inject(
    'plugins.item',
    () => ctx.slots.register(
      {
        name: 'plugins.item',
        id: TAVILY_SETTINGS_NAMESPACE,
        order: 40,
        // A thunk, so the label follows a language switch without re-registering
        // the entry (the slot owner resolves it at read time).
        label: () => t('title'),
        // Declaring the namespace also puts the framework's own `t` seat on the
        // props; ours wins the merge and carries the interpolation fallback.
        locale: TAVILY_SETTINGS_NAMESPACE,
        inject: () => ({ card: form, t }),
      },
      ConfigCard,
    ),
  )), 'tavily: config page')
}

// ---- Card UI ----

/** Props the slot injects into {@link ConfigCard}. */
interface ConfigCardProps {
  /** Namespace-bound translate, present in both registrations' inject faces. */
  t: TranslateLike
  /**
   * The staged-form controller this card drives. It is spelled `card` rather
   * than `form` because `plugins.item`'s owner props already own that name —
   * see the registration comment above.
   */
  card?: CardForm
  /** Which rendering the manager asked for: a one-line list row or the full panel. */
  view?: 'summary' | 'page'
}

/**
 * The one-line row the manager shows inside its plugin list.
 * @param form - the controller.
 * @param shell - the card projection.
 * @param t - namespace-bound translate.
 * @returns the row element.
 */
function summaryRow(form: CardForm, shell: CardShell, t: TranslateLike): React.ReactElement {
  const notes = [
    t('description'),
    keySummary(form.keyRows(), t),
    ...shell.dirty ? [t('summary.dirty')] : [],
    ...shell.failed ? [t('summary.failed')] : [],
    // `writable` is `false` in the host's initial snapshot (status 'loading'), so
    // testing it alone would make the first summary line claim "read-only" before
    // the host has answered anything. Only a settled, non-writable document is
    // actually read-only.
    ...shell.status === 'ready' && !shell.writable ? [t('summary.readOnly')] : [],
  ]
  return React.createElement('span', { className: 'dstav-summary' }, notes.join(' · '))
}

/**
 * One phrase for the key plane's overall state.
 *
 * The honesty rule of the old single badge still applies per row: an unanswered
 * read must not be reported as "no key configured", so any unknown row wins over
 * a known one. A mixed list reports how many references resolved instead of
 * letting one row speak for all of them.
 * @param rows - the rendered key rows.
 * @param t - namespace-bound translate.
 * @returns the summary phrase.
 */
function keySummary(rows: readonly KeyRowState[], t: TranslateLike): string {
  if (rows.length === 0) return t('summary.secretUnset')
  if (rows.some(row => row.unknown)) return t('summary.secretUnknown')
  const configured = rows.filter(row => row.configured).length
  if (configured === 0) return t('summary.secretUnset')
  if (configured === rows.length) return t('summary.secretSet')
  return t('summary.secretPartial', { configured, total: rows.length })
}

/**
 * Render the card. Every hook is declared above every early return: switching
 * from "loading" to "ready" re-renders, and React would throw "Rendered more
 * hooks than during the previous render" if a hook sat below one.
 * @param props - the controller and translate injected by the slot registration,
 *   plus the view.
 * @returns the card element.
 */
function ConfigCard({ t, card, view }: ConfigCardProps): React.ReactElement {
  // `useSyncExternalStore` rather than subscribe-in-an-effect: a publish landing
  // between the first render and the effect would otherwise be lost, leaving the
  // card on "loading" until the next user input. `shell()` returns a cached
  // object, so React's identity check re-renders only on a real change.
  const subscribe = React.useCallback(
    (notify: () => void) => card?.subscribe(notify) ?? (() => {}),
    [card],
  )
  const shell = React.useSyncExternalStore(subscribe, () => card?.shell() as CardShell)

  // The controller is read through a local alias so the render helpers below can
  // keep their `form` parameter name; only the PROP key had to change.
  const form = card
  if (form === undefined) {
    return statusCard(t('state.unmounted.title'), t('state.unmounted.body'))
  }
  if (view === 'summary') return summaryRow(form, shell, t)
  if (!shell.available) {
    if (shell.status === 'unavailable') {
      return statusCard(
        t('state.unavailable.title', { ns: TAVILY_SETTINGS_NAMESPACE }),
        t('state.unavailable.body'),
        t('state.unavailable.remedy'),
      )
    }
    return statusCard(t('state.loading.title'), t('state.loading.body'))
  }

  // No collapsible header: the manager's detail page already shows the plugin's
  // name and this entry's summary line above the config section, so a second
  // title with an expand step would be pure ceremony — the fields render directly
  // (0.2.2, where the manager is the only host of this page). A `div`, not the
  // `li` this card started as: the host mounts the item inside a `section`, where
  // a list item is invalid structure and is announced oddly by assistive tech.
  // The class names are unchanged — every rule in `styles.ts` is a `.dstav-*` class.
  return React.createElement(
    'div',
    { className: 'dstav-body' },
    shell.writable
      ? null
      : React.createElement(
        'p',
        { className: 'dstav-read-only', role: 'status' },
        t('readOnly.note'),
      ),
    // The key list is its own plane (settings list + credential literals), so it
    // renders as a panel ahead of the plain settings fields.
    React.createElement(KeysPanel, { form, shell, t }),
    // Field order is the model's; every row renders its own declaration and
    // routes edits back into the staged form.
    FIELDS.map(spec => React.createElement(FieldRow, {
      key: spec.field,
      form,
      spec,
      shell,
      t,
    })),
    footer(shell, form, t),
  )
}

/** The key plane's presentation state, derived once so label and tone cannot drift. */
type KeyStatus = 'saving' | 'dirty' | 'unknown' | 'set' | 'unset'

/**
 * Which state one row's badge reports, most transient first: what the user is
 * doing right now (`saving`, `dirty`) outranks what the host last said, and an
 * unverified `unknown` outranks both known states because it must not be
 * presented as a fact.
 * @param row - the row's state.
 * @returns the status.
 */
function keyStatus(row: KeyRowState): KeyStatus {
  if (row.saving) return 'saving'
  if (row.dirty) return 'dirty'
  if (row.unknown) return 'unknown'
  return row.configured ? 'set' : 'unset'
}

/** Copy key per status. */
const STATUS_COPY: Record<KeyStatus, CopyKey> = {
  saving: 'key.saving',
  dirty: 'key.dirty',
  unknown: 'key.unknown',
  set: 'key.configured',
  unset: 'key.unconfigured',
}

/**
 * Tag tones per status, copied from the host's Tag primitive
 * (`dsh-client-ui-primitives/lib/Tag.module.css`): a plugin may not import that
 * package, so the palette rides the same `--dsw-alias-*` tokens instead. A
 * configured key reads `success`; an unverified state reads `warning`, because the
 * neutral grey is exactly what "off" looks like; a positively unset key stays
 * `outline`; a pending edit is `info` and a save in flight is `quiet`.
 */
const STATUS_TONE: Record<KeyStatus, string> = {
  saving: 'quiet',
  dirty: 'info',
  unknown: 'warning',
  set: 'success',
  unset: 'outline',
}

/** Props of {@link KeysPanel}. */
interface KeysPanelProps {
  form: CardForm
  /** The card-wide projection (locks the controls during a save). */
  shell: CardShell
  /** Namespace-bound translate. */
  t: TranslateLike
}

/**
 * The API-key list: one row per credential reference plus the add control.
 *
 * The LIST belongs to the settings document while each literal belongs to the
 * credential domain, so the panel owns two independent affordances: row
 * add/remove/rename edits the list, the value boxes stage credentials. Removing a
 * row only drops it from the list — the copy under it says so, because a user
 * deleting a row must not be surprised by a deleted secret.
 * @param props - the form controller, the card projection and translate.
 * @returns the panel element.
 */
function KeysPanel({ form, shell, t }: KeysPanelProps): React.ReactElement {
  const rows = form.keyRows()
  // Add/remove/rename write the settings LIST, so a read-only document cannot
  // store them. The value boxes write the credential domain instead — that plane
  // is independent, so they stay editable when only the settings document is
  // read-only (the old single-key control had the same split).
  const listDisabled = !shell.writable || shell.saving
  const saving = shell.saving
  return React.createElement(
    'div',
    { className: 'dstav-keys' },
    React.createElement(
      'div',
      { className: 'dstav-keys-head' },
      React.createElement('span', { className: 'dstav-keys-title' }, t('keys.title')),
      React.createElement(
        'button',
        {
          type: 'button',
          className: 'dstav-keys-add',
          disabled: listDisabled,
          onClick: () => form.addKey(),
        },
        t('keys.add'),
      ),
    ),
    React.createElement('p', { className: 'dstav-hint' }, t('keys.hint')),
    ...rows.map((row, index) => React.createElement(KeyRow, {
      key: row.id,
      form,
      row,
      position: index,
      listDisabled,
      saving,
      t,
    })),
    rows.length === 0
      ? React.createElement('p', { className: 'dstav-hint' }, t('keys.empty'))
      : null,
    React.createElement('p', { className: 'dstav-hint' }, t('keys.removeHint')),
  )
}

/** Props of {@link KeyRow}. */
interface KeyRowProps {
  form: CardForm
  /** The row's rendered state. */
  row: KeyRowState
  /** Zero-based row position, used only to name an empty reference in aria copy. */
  position: number
  /** Whether add/remove/rename are locked (read-only document or save in flight). */
  listDisabled: boolean
  /** Whether a save is in flight (locks the literal too, so the plan is not raced). */
  saving: boolean
  /** Namespace-bound translate. */
  t: TranslateLike
}

/**
 * One API-key row: reference name (settings), credential value (credential
 * domain), the host's answer as a badge, and the remove control.
 *
 * A component rather than a render helper so it can own its `useId` calls: an id
 * has to be derived from a hook, and a hook called from a helper would change the
 * card's hook count between renders. Every control is programmatically tied to
 * its label and to the message that explains it, and the row's reference is
 * exposed as `data-ref` so the DOM states which row a test is looking at.
 * @param props - the controller, the row, its position and the lock flags.
 * @returns the row element.
 */
function KeyRow({ form, row, position, listDisabled, saving, t }: KeyRowProps): React.ReactElement {
  // Instance-unique ids, so two cards in one document (a manager row AND a
  // detail page, or two plugin entries) cannot collide on `id`/`htmlFor`.
  const refInputId = React.useId()
  const refMessageId = React.useId()
  const valueInputId = React.useId()
  const valueMessageId = React.useId()
  const noteId = React.useId()
  // The badge reports what is KNOWN: a read that has not answered (or failed) is
  // `unknown`, and "not configured" there would assert something the host never
  // said. Label and tone come from one derived state so they cannot drift.
  const status = keyStatus(row)
  const statusLabel = t(STATUS_COPY[status])
  const statusClass = `dstav-badge dstav-badge-${STATUS_TONE[status]}`
  // A bad reference name is refused at Save, so it reports its own message and
  // flags the control instead of only disabling the footer button.
  const refInvalid = row.refInvalid || row.refDuplicate
  const refMessage = row.refInvalid
    ? t('keys.ref.invalid')
    : row.refDuplicate ? t('keys.ref.duplicate') : t('keys.ref.hint')
  // A read-only reference is explained, not just greyed out: `writable: false`
  // means the credentials domain refuses UI writes because another layer supplies
  // the value (the docs name `env`, `file`, `project-env`, `user-env`), so the
  // user needs to know which layer to change instead of retyping the key here.
  const readOnly = !row.unknown && !row.writable
  const readOnlyNote = readOnly
    ? t('key.readOnlyNote', { source: sourceLabel(row.source, t) })
    : undefined
  // The remove button's accessible name names the row: several "Remove" buttons
  // in one list would otherwise be indistinguishable to a screen reader.
  const removeName = row.ref.length > 0 ? row.ref : String(position + 1)
  return React.createElement(
    'div',
    { className: 'dstav-keyrow', 'data-ref': row.ref },
    React.createElement(
      'div',
      { className: 'dstav-keyrow-head' },
      React.createElement(
        'label',
        { className: 'dstav-keyrow-label', htmlFor: refInputId },
        t('keys.ref.label'),
      ),
      React.createElement(
        'span',
        { className: 'dstav-badges' },
        React.createElement('span', { className: statusClass }, statusLabel),
      ),
      React.createElement(
        'button',
        {
          type: 'button',
          className: 'dstav-keyrow-remove',
          'aria-label': t('keys.remove.aria', { ref: removeName }),
          disabled: listDisabled,
          onClick: () => form.removeKey(row.id),
        },
        t('keys.remove'),
      ),
    ),
    React.createElement('input', {
      id: refInputId,
      className: refInvalid ? 'dstav-input dstav-keyrow-ref dstav-input-invalid' : 'dstav-input dstav-keyrow-ref',
      type: 'text',
      autoComplete: 'off',
      spellCheck: false,
      value: row.ref,
      disabled: listDisabled,
      'aria-describedby': refMessageId,
      ...refInvalid ? { 'aria-invalid': true } : {},
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => form.renameKey(row.id, event.target.value),
    }),
    React.createElement(
      'p',
      { id: refMessageId, className: refInvalid ? 'dstav-invalid' : 'dstav-hint' },
      refMessage,
    ),
    React.createElement(
      'label',
      { className: 'dstav-keyrow-label', htmlFor: valueInputId },
      t('key.label'),
    ),
    React.createElement('input', {
      id: valueInputId,
      className: 'dstav-input dstav-keyrow-value',
      type: 'password',
      autoComplete: 'off',
      spellCheck: false,
      placeholder: row.configured ? t('key.placeholder.replace') : t('key.placeholder.enter'),
      value: row.staged,
      // A read-only source refuses writes for this reference, so its box is
      // disabled even when the rest of the document is editable. A save in
      // flight locks it too: staging a literal the plan does not know about
      // would leave the row showing a value nobody is writing.
      disabled: saving || readOnly,
      // Every message about this control is programmatically tied to it; the
      // read-only note joins the hint while it renders.
      'aria-describedby': readOnly ? `${valueMessageId} ${noteId}` : valueMessageId,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => form.editKeyValue(row.id, event.target.value),
    }),
    React.createElement(
      'p',
      { id: valueMessageId, className: 'dstav-hint' },
      t('key.hint', { ref: row.ref }),
    ),
    ...readOnlyNote === undefined ? [] : [React.createElement(
      'p',
      { id: noteId, className: 'dstav-read-only dstav-key-note', role: 'status' },
      readOnlyNote,
    )],
  )
}

/**
 * Name the layer supplying a credential value.
 *
 * The credentials service calls `source` a provider-defined id and the local
 * provider uses `env`, `file`, `project-env` and `user-env`; anything else is
 * reported by id rather than guessed at.
 * @param source - the provider-defined layer id, or undefined when unconfigured.
 * @param t - namespace-bound translate.
 * @returns human text for the layer.
 */
function sourceLabel(source: string | undefined, t: TranslateLike): string {
  if (source === undefined) return t('key.source.unknown')
  const known: Record<string, CopyKey> = {
    'env': 'key.source.env',
    'project-env': 'key.source.projectEnv',
    'user-env': 'key.source.userEnv',
    'file': 'key.source.file',
  }
  const key = known[source]
  return key === undefined ? t('key.source.other', { source }) : t(key)
}

/**
 * The discard/save footer.
 * @param shell - the card-wide projection (its `dirty` already folds in the key
 *   plane, so the key draft can be discarded and cannot be forgotten by Save).
 * @param form - the form controller.
 * @param t - namespace-bound translate.
 * @returns the footer element.
 */
function footer(
  shell: CardShell,
  form: CardForm,
  t: TranslateLike,
): React.ReactElement {
  const pending = shell.dirty
  return React.createElement(
    'div',
    { className: 'dstav-footer' },
    shell.failed
      ? React.createElement(
        'p',
        { className: 'dstav-failed', role: 'status' },
        t('footer.failed'),
      )
      : null,
    React.createElement(
      'button',
      {
        type: 'button',
        className: 'dstav-discard',
        disabled: !pending || shell.saving,
        onClick: () => form.discard(),
      },
      t('footer.discard'),
    ),
    React.createElement(
      'button',
      {
        type: 'button',
        className: 'dstav-save',
        disabled: !pending || shell.invalid || shell.saving,
        onClick: () => { void form.save() },
      },
      shell.saving ? t('footer.saving') : t('footer.save'),
    ),
  )
}

/** Props of {@link FieldRow}. */
interface FieldRowProps {
  form: CardForm
  /** The field's declaration. */
  spec: FieldSpec
  /** The card-wide projection. */
  shell: CardShell
  /** Namespace-bound translate (labels, hints and invalid copy are keys on the
   * spec, so the model stays language-free). */
  t: TranslateLike
}

/**
 * Render one settings field.
 *
 * A component rather than a render helper so it can own its `useId` calls — see
 * {@link KeyRow} for why a hook in a helper would be a hook-order hazard.
 * @param props - the form controller, the field's declaration, the card-wide
 *   projection, and translate.
 * @returns the field row.
 */
function FieldRow({ form, spec, shell, t }: FieldRowProps): React.ReactElement {
  const state = form.fieldState(spec.field)
  // Editing during a save would stage an edit the in-flight plan knows nothing
  // about; lock the controls for the duration instead.
  const disabled = !shell.writable || shell.saving
  // Instance-unique ids: the label points at the control, and the control points
  // back at the single message under it, so a screen reader reads the hint (or
  // the refusal) as the control's description.
  const inputId = React.useId()
  const messageId = React.useId()
  const inputClass = state.invalid ? 'dstav-input dstav-input-invalid' : 'dstav-input'
  return React.createElement(
    'div',
    { className: 'dstav-field' },
    React.createElement(
      'div',
      { className: 'dstav-field-head' },
      React.createElement('label', { className: 'dstav-label', htmlFor: inputId }, t(spec.labelKey)),
      state.overridden
        ? React.createElement(
          'span',
          { className: 'dstav-badges' },
          React.createElement('span', { className: 'dstav-badge dstav-badge-neutral' }, t('badge.overridden')),
          React.createElement(
            'button',
            { type: 'button', className: 'dstav-reset', disabled, onClick: () => form.clear(spec.field) },
            t('badge.reset'),
          ),
        )
        : null,
    ),
    fieldControl(form, spec, state, inputId, messageId, inputClass, disabled, t),
    React.createElement(
      'p',
      { id: messageId, className: state.invalid ? 'dstav-invalid' : 'dstav-hint' },
      state.invalid
        ? t(spec.invalidKey ?? 'invalid.fallback')
        : t(spec.hintKey),
    ),
  )
}

/**
 * The editable control for one field.
 *
 * `text`/`number`/`textlist` share an `<input>`; `select` gets a dropdown whose
 * empty option means "inherit the base layer"; `boolean` gets a checkbox whose
 * draft text comes from the model.
 * @param form - the form controller.
 * @param spec - the field's declaration.
 * @param state - the field's rendered state.
 * @param inputId - the control's instance-unique DOM id (also the label's `htmlFor`).
 * @param messageId - id of the hint/invalid message describing this control.
 * @param inputClass - class for text-like controls.
 * @param disabled - whether writes are impossible right now.
 * @param t - namespace-bound translate (the "(not set)" states).
 * @returns the control element.
 */
function fieldControl(
  form: CardForm,
  spec: FieldSpec,
  state: ReturnType<CardForm['fieldState']>,
  inputId: string,
  messageId: string,
  inputClass: string,
  disabled: boolean,
  t: TranslateLike,
): React.ReactElement {
  if (spec.kind === 'select') {
    return React.createElement(
      'select',
      {
        id: inputId,
        className: inputClass,
        'aria-describedby': messageId,
        ...state.invalid ? { 'aria-invalid': true } : {},
        value: state.text,
        disabled,
        onChange: (event: React.ChangeEvent<HTMLSelectElement>) => form.edit(spec.field, event.target.value),
      },
      // The empty value is a real choice — "inherit the layer below" — so it needs
      // a label of its own, not a blank option.
      React.createElement('option', { value: '' }, t('field.unset')),
      (spec.options ?? []).map(option => React.createElement('option', { key: option, value: option }, option)),
    )
  }
  if (spec.kind === 'boolean') {
    // A native checkbox already carries role/checked semantics; it only needs the
    // description wired up, never a redundant `role`/`aria-checked`.
    return React.createElement('input', {
      id: inputId,
      className: 'dstav-checkbox',
      type: 'checkbox',
      'aria-describedby': messageId,
      checked: form.booleanField(spec.field) === true,
      disabled,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
        form.edit(spec.field, booleanText(event.target.checked))
      },
    })
  }
  return React.createElement('input', {
    id: inputId,
    className: inputClass,
    type: 'text',
    ...spec.kind === 'number' ? { inputMode: 'numeric' as const } : {},
    'aria-describedby': messageId,
    ...state.invalid ? { 'aria-invalid': true } : {},
    value: state.text,
    placeholder: spec.placeholder ?? (spec.kind === 'number' ? t('field.unset') : ''),
    disabled,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => form.edit(spec.field, event.target.value),
  })
}

/**
 * A read-only status card explaining why the editable form cannot be shown.
 * Every string arrives already resolved through `t`, so this helper stays a
 * pure layout function.
 * @param title - the headline.
 * @param body - what happened.
 * @param remedy - optional next step.
 * @returns the card element.
 */
function statusCard(title: string, body: string, remedy?: string): React.ReactElement {
  return React.createElement(
    // Same reasoning as the editable card: the hosts mount an item in a
    // non-list container, so the root is a neutral `div`.
    'div',
    { className: 'dstav-card' },
    React.createElement(
      'div',
      { className: 'dstav-status' },
      React.createElement('p', { className: 'dstav-status-title' }, title),
      React.createElement('p', { className: 'dstav-status-body' }, body),
      remedy === undefined ? null : React.createElement('p', { className: 'dstav-status-body' }, remedy),
    ),
  )
}
