/**
 * The card's MODEL: which fields exist, how a draft becomes a section value, and
 * the staged-write controller behind Save.
 *
 * Split out of the view on purpose — nothing here imports React or touches the
 * DOM, so the smoke test drives the whole write planner with stub services
 * (`pnpm test`), which is where a silent bug would otherwise corrupt a user's
 * settings document. `config-card.ts` renders what this module reports.
 *
 * WRITE SEMANTICS (mirrors the in-box cards):
 * - A draft the field's own rules refuse refuses the WHOLE save: applying the
 *   valid half would leave the document describing something nobody asked for.
 * - A write is confirmed by re-reading the user layer, not by the promise
 *   resolving: a host that accepts the call and keeps the old value must show up
 *   as a failure, not as a silent no-op with the draft cleared.
 * - Only the fields this save planned are dropped on the way out, so anything
 *   typed while the writes were in flight stays as the next edit.
 *
 * KEY PLANE (the API-key list):
 * - The rows the view shows come from a staged draft, else the section's
 *   `apiKeyEnvs`, else `[apiKeyEnv]` — so a legacy one-key entry opens as one row.
 * - The row LIST is settings (`apiKeyEnvs`); the literals are NOT. Each literal
 *   goes to the credential domain under its row's own reference and is confirmed
 *   by a `describe` read, exactly like a field write is confirmed by re-reading
 *   the user layer.
 * - Removing a row never deletes a stored credential: it only stops the list from
 *   referencing it, which is why the UI says so in plain words.
 *
 * State matrix the view renders against (the card never silently disappears):
 * - `undefined` form: the settings services were absent at mount.
 * - scope `loading`: the host has not answered yet.
 * - scope `unavailable`: hidden from the web surface, or preferences are held in
 *   memory (a non-loopback page).
 * - scope `ready`: the editable form.
 * @module dsh-tavily-search-plugin/client/card-model
 */

import { TAVILY_API_KEY_ENV } from '../shared.ts'
import {
  TAVILY_EXTRACT_DEPTHS,
  TAVILY_EXTRACT_FORMATS,
  TAVILY_SEARCH_DEPTHS,
  TAVILY_TIME_RANGES,
  TAVILY_TOPICS,
} from '../shared.ts'
import type { ConfigFormLike, ConfigSnapshot, RemoteLike } from './types.ts'
import type { CopyKey } from './locales.ts'

// Re-exported so `pnpm test` can assert every field key exists in BOTH language
// tables without reaching into the browser-only bundle.
export { en, zh } from './locales.ts'
export type { CopyKey } from './locales.ts'

// ---- Field declaration ----

/** One editable field of the settings section. */
export interface FieldSpec {
  /** Settings-section field name (the key written to the user layer). */
  field: string
  kind: 'text' | 'number' | 'select' | 'textlist' | 'boolean'
  /** Copy key for the visible label — `t(labelKey)`, never the copy itself. */
  labelKey: CopyKey
  /** Copy key for the hint under the control. */
  hintKey: CopyKey
  /** Copy key shown instead of the hint while the draft is invalid. */
  invalidKey?: CopyKey
  /** Number-field floor (mirrors the schema, so a bad draft is caught before Save). */
  min?: number
  /** Number-field ceiling (mirrors the schema). */
  max?: number
  /**
   * Extra draft format the host schema enforces on top of `kind`. `'date'` is the
   * host's `z.string().pattern(YYYY_MM_DD)`: without it an `'text'` field would
   * accept anything non-empty, and Save would only fail at the host's schema with
   * the generic footer message.
   */
  format?: 'date'
  /** Options for `select` fields — the verbatim wire values, shared with the host. */
  options?: readonly string[]
  /** Placeholder for text / textlist inputs (an example value, not copy). */
  placeholder?: string
}

/**
 * The card's fields, in render order. Options come from `../shared.ts` so a
 * vocabulary change cannot desynchronize this dropdown from the request body the
 * host builds, and `min`/`max`/`format` mirror the host schema so a draft the host
 * would refuse is refused before the round trip.
 */
export const FIELDS: readonly FieldSpec[] = [
  { field: 'baseURL', kind: 'text', labelKey: 'field.baseURL.label', hintKey: 'field.baseURL.hint' },
  {
    field: 'maxResults',
    kind: 'number',
    labelKey: 'field.maxResults.label',
    hintKey: 'field.maxResults.hint',
    invalidKey: 'field.maxResults.invalid',
    min: 1,
    max: 20,
  },
  {
    field: 'searchDepth',
    kind: 'select',
    labelKey: 'field.searchDepth.label',
    hintKey: 'field.searchDepth.hint',
    options: TAVILY_SEARCH_DEPTHS,
  },
  {
    field: 'topic',
    kind: 'select',
    labelKey: 'field.topic.label',
    hintKey: 'field.topic.hint',
    options: TAVILY_TOPICS,
  },
  {
    field: 'timeRange',
    kind: 'select',
    labelKey: 'field.timeRange.label',
    hintKey: 'field.timeRange.hint',
    options: TAVILY_TIME_RANGES,
  },
  {
    field: 'days',
    kind: 'number',
    labelKey: 'field.days.label',
    hintKey: 'field.days.hint',
    invalidKey: 'field.days.invalid',
    min: 0,
  },
  {
    field: 'startDate',
    kind: 'text',
    labelKey: 'field.startDate.label',
    hintKey: 'field.startDate.hint',
    invalidKey: 'field.startDate.invalid',
    format: 'date',
    placeholder: '2026-01-01',
  },
  {
    field: 'endDate',
    kind: 'text',
    labelKey: 'field.endDate.label',
    hintKey: 'field.endDate.hint',
    invalidKey: 'field.endDate.invalid',
    format: 'date',
    placeholder: '2026-12-31',
  },
  {
    field: 'chunksPerSource',
    kind: 'number',
    labelKey: 'field.chunksPerSource.label',
    hintKey: 'field.chunksPerSource.hint',
    invalidKey: 'field.chunksPerSource.invalid',
    min: 1,
    max: 3,
  },
  {
    field: 'snippetMaxChars',
    kind: 'number',
    labelKey: 'field.snippetMaxChars.label',
    hintKey: 'field.snippetMaxChars.hint',
    invalidKey: 'field.snippetMaxChars.invalid',
    min: 16,
  },
  {
    field: 'includeDomains',
    kind: 'textlist',
    labelKey: 'field.includeDomains.label',
    hintKey: 'field.includeDomains.hint',
    placeholder: 'example.com, news.site.org',
  },
  {
    field: 'excludeDomains',
    kind: 'textlist',
    labelKey: 'field.excludeDomains.label',
    hintKey: 'field.excludeDomains.hint',
    placeholder: 'spam.example, junk.org',
  },
  // ---- native extraction tools (tavily_extract / tavily_map / tavily_crawl) ----
  {
    field: 'toolsEnabled',
    kind: 'boolean',
    labelKey: 'field.toolsEnabled.label',
    hintKey: 'field.toolsEnabled.hint',
  },
  {
    field: 'extractDepth',
    kind: 'select',
    labelKey: 'field.extractDepth.label',
    hintKey: 'field.extractDepth.hint',
    options: TAVILY_EXTRACT_DEPTHS,
  },
  {
    field: 'extractFormat',
    kind: 'select',
    labelKey: 'field.extractFormat.label',
    hintKey: 'field.extractFormat.hint',
    options: TAVILY_EXTRACT_FORMATS,
  },
  {
    field: 'timeoutSeconds',
    kind: 'number',
    labelKey: 'field.timeoutSeconds.label',
    hintKey: 'field.timeoutSeconds.hint',
    invalidKey: 'field.timeoutSeconds.invalid',
    min: 5,
    max: 300,
  },
  {
    field: 'contentMaxChars',
    kind: 'number',
    labelKey: 'field.contentMaxChars.label',
    hintKey: 'field.contentMaxChars.hint',
    invalidKey: 'field.contentMaxChars.invalid',
    min: 1000,
  },
  {
    field: 'crawlLimit',
    kind: 'number',
    labelKey: 'field.crawlLimit.label',
    hintKey: 'field.crawlLimit.hint',
    invalidKey: 'field.crawlLimit.invalid',
    min: 1,
    max: 100,
  },
  {
    field: 'crawlMaxDepth',
    kind: 'number',
    labelKey: 'field.crawlMaxDepth.label',
    hintKey: 'field.crawlMaxDepth.hint',
    invalidKey: 'field.crawlMaxDepth.invalid',
    min: 1,
    max: 5,
  },
  {
    field: 'crawlMaxBreadth',
    kind: 'number',
    labelKey: 'field.crawlMaxBreadth.label',
    hintKey: 'field.crawlMaxBreadth.hint',
    invalidKey: 'field.crawlMaxBreadth.invalid',
    min: 1,
    max: 500,
  },
  {
    field: 'mapLimit',
    kind: 'number',
    labelKey: 'field.mapLimit.label',
    hintKey: 'field.mapLimit.hint',
    invalidKey: 'field.mapLimit.invalid',
    min: 1,
    max: 500,
  },
]

const FIELD_BY_NAME = new Map(FIELDS.map(spec => [spec.field, spec]))

/**
 * The spec for one field.
 * @param field - settings-section field name.
 * @returns the spec.
 * @throws {Error} when the field is misspelled — every caller passes a name from
 *   {@link FIELDS}, so a miss means the two lists drifted, which must not render
 *   an empty control.
 */
export function fieldSpec(field: string): FieldSpec {
  const spec = FIELD_BY_NAME.get(field)
  if (spec === undefined) throw new Error(`web-search-tavily: unknown card field "${field}"`)
  return spec
}

// ---- State ----

/** One staged draft: a new text, or "drop the user override". */
export type StagedEdit =
  | { kind: 'edit'; text: string }
  | { kind: 'clear' }

/** One write Save will run (or refuse), derived from a staged draft. */
export type FieldWrite =
  | { kind: 'set'; field: string; value: unknown }
  | { kind: 'clear'; field: string }
  | { kind: 'refused'; field: string }

/** What the view renders for one field. */
export interface FieldState {
  /** Current text in the control. */
  text: string
  /** Saving this draft would leave (or keep) a user-layer override. */
  overridden: boolean
  /** This field's staged draft would be refused by its own rules. */
  invalid: boolean
}

/** The card-wide projection the header and footer read. */
export interface CardShell {
  status: 'loading' | 'ready' | 'unavailable'
  available: boolean
  writable: boolean
  dirty: boolean
  invalid: boolean
  saving: boolean
  failed: boolean
}

/**
 * What the credentials domain last answered about one reference.
 *
 * Kept per REFERENCE, not per row: renaming a row points it at another reference,
 * whose facts are either already known or fetched again, and renaming back shows
 * the old answer without a round trip.
 */
interface KeyFacts {
  /** The credentials domain has a value for this reference; meaningless while `unknown`. */
  configured: boolean
  /** Source layer supplying the value, when the host named one. */
  source?: string
  /** The domain accepts writes. Writes are refused while a read-only source shadows the reference. */
  writable: boolean
  /**
   * The host has not answered, or could not be asked, so `configured` is the last
   * state that was KNOWN rather than a fact. The badge must not turn this into the
   * claim "no key configured" — the credentials service documents that a read can
   * fail, and an unverified "unconfigured" is exactly the assertion a key owner
   * would misread as "my key is gone".
   */
  unknown: boolean
}

/** The credential plane before the host has answered anything. */
function idleKeyFacts(): KeyFacts {
  return { configured: false, writable: true, unknown: true }
}

/** One staged API-key row: the reference name plus the literal typed into it. */
interface KeyRowDraft {
  /**
   * Stable row identity, deliberately separate from the reference name: renaming
   * a row must keep the literal the user already typed there, and React needs a
   * key that survives the rename.
   */
  id: string
  /** Reference name as typed; may be invalid or duplicated until Save refuses it. */
  ref: string
  /** Staged literal (`''` when this row has no new value). */
  value: string
}

/** What the view renders for one API-key row. */
export interface KeyRowState extends KeyFacts {
  /** Stable row identity (see {@link KeyRowDraft.id}). */
  id: string
  /** Current reference name (a draft, so it can be invalid or duplicated). */
  ref: string
  /** Staged literal, `''` when this row has no new value. */
  staged: string
  /** A non-empty literal is staged. */
  dirty: boolean
  /** A save is in flight (the model locks the controls, the badge reports it). */
  saving: boolean
  /** The reference name is not a POSIX identifier (empty counts as invalid). */
  refInvalid: boolean
  /** The reference name repeats another row's. */
  refDuplicate: boolean
}

/**
 * Most references one `credentials.describe` call may carry.
 *
 * The domain caps a batch, so a card with more rows splits the read instead of
 * dropping the state of every row past the cap.
 */
const KEY_DESCRIBE_BATCH = 64

/**
 * Grammar the credential seam accepts for a reference name.
 *
 * Mirrors the host's `POSIX_IDENTIFIER` in `../index.ts`: a name the host would
 * refuse is refused here, before Save can only fail at the schema with the
 * generic footer message.
 */
const POSIX_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/

/** The reference-list change one Save will run. */
type KeyRefsWrite =
  | { kind: 'set'; refs: string[] }
  | { kind: 'clear' }

/** One staged literal one Save will commit. */
interface KeyValueWrite {
  rowId: string
  ref: string
  value: string
}

/** The key plane's share of one Save. */
interface KeySavePlan {
  refs: KeyRefsWrite | undefined
  values: KeyValueWrite[]
  refused: boolean
}

/** Remote event announcing that a credential reference changed. */
const CREDENTIAL_UPDATED_EVENT = 'credentials/reference-updated'

// ---- Form controller ----

/**
 * Staged form. Edits never touch the document: `save` is the single mutation
 * point, and it confirms each write against the host's user layer before the
 * draft is dropped.
 */
export class CardForm {
  private readonly staged = new Map<string, StagedEdit>()
  private readonly listeners = new Set<() => void>()
  private readonly disposeScope: () => void
  private readonly disposeRemote: () => void
  private saving = false
  private failed = false
  /**
   * Staged API-key rows. `undefined` means "untouched", so the view renders the
   * section's effective reference list; an empty array is a real edit (the user
   * removed every row, which Save turns into "clear `apiKeyEnvs`").
   */
  private keyDraft: KeyRowDraft[] | undefined
  /** Monotonic id source for key rows (see {@link KeyRowDraft.id}). */
  private keyIdSeq = 0
  /** Last known facts per reference (see {@link KeyFacts}). */
  private readonly keyFacts = new Map<string, KeyFacts>()
  /**
   * Bumped by every read that will publish. A response whose token is stale is
   * dropped: it describes a row list the user has since changed.
   */
  private keyReadToken = 0
  /** Cached projection: `useSyncExternalStore` needs a value that is stable between publishes. */
  private shellState: CardShell
  private plannedWrites: FieldWrite[]

  constructor(
    private readonly scope: ConfigFormLike,
    private readonly remote: RemoteLike,
  ) {
    this.plannedWrites = this.buildPlan()
    this.shellState = this.buildShell()
    this.disposeScope = scope.subscribe(() => this.publish())
    // The effective reference list is knowable before the host's first answer: an
    // unresolved section falls back to the default reference, exactly like the
    // host's own resolution rule.
    void this.refreshKeys()
    // The payload is a ref string on current DSH; older builds wrapped it in
    // `{ref}`. Only references this card renders are interesting.
    this.disposeRemote = remote.$on(CREDENTIAL_UPDATED_EVENT, (payload) => {
      const ref = credentialRefOf(payload)
      if (ref === undefined) {
        // A payload without a reference invalidates the whole plane.
        void this.refreshKeys(true)
        return
      }
      if (this.effectiveKeyRows().some(row => row.ref === ref)) void this.reloadKey(ref)
    })
  }

  /** Release every subscription this form owns. */
  dispose(): void {
    this.disposeScope()
    this.disposeRemote()
    this.listeners.clear()
  }

  /** Observe form changes (returns a disposer). */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** The card-wide projection (same object until the next change). */
  shell(): CardShell {
    return this.shellState
  }

  /** The writes Save would run right now, in staging order. */
  plan(): readonly FieldWrite[] {
    return this.plannedWrites
  }

  /** What the view renders for one field. */
  fieldState(field: string): FieldState {
    const snapshot = this.scope.getSnapshot()
    const value = recordOf(snapshot.value)
    const user = recordOf(snapshot.user)
    const staged = this.staged.get(field)
    const draft = staged === undefined
      ? stringOf(value?.[field])
      : staged.kind === 'edit'
        ? staged.text
        : ''
    return {
      text: draft,
      // A staged edit answers for itself, so the badge previews the save instead
      // of reporting a state the pending edit already contradicts.
      overridden: staged === undefined ? Object.hasOwn(user ?? {}, field) : staged.kind === 'edit',
      // Only a draft can be invalid: a composition value outside this card's
      // rules is the host's business and must not paint the card red.
      invalid: staged?.kind === 'edit' ? !isValidDraft(fieldSpec(field), staged.text) : false,
    }
  }

  /**
   * The effective boolean of a `boolean` field (staged draft, else the resolved
   * section, else unset). Typed so callers never compare raw draft strings.
   */
  booleanField(field: string): boolean | undefined {
    const text = this.fieldState(field).text
    if (text === 'true') return true
    if (text === 'false') return false
    return undefined
  }

  /**
   * The API-key rows the view renders, in rotation order.
   *
   * Structural equality is not promised: the view re-reads this on every publish,
   * and callers only render it.
   * @returns one state per effective row (a staged draft wins over the section).
   */
  keyRows(): readonly KeyRowState[] {
    const rows = this.effectiveKeyRows()
    const counts = new Map<string, number>()
    for (const row of rows) counts.set(row.ref, (counts.get(row.ref) ?? 0) + 1)
    // A row whose reference only exists in the staged draft has no host value to
    // ask about; it renders as a known "unconfigured" row rather than "unknown",
    // because the question has not been asked yet (see refreshKeys).
    const sectionRefs = new Set(credentialRefsIn(this.scope.getSnapshot()))
    return rows.map((row) => {
      const facts = this.keyFacts.get(row.ref)
        ?? (sectionRefs.has(row.ref) ? idleKeyFacts() : { configured: false, writable: true, unknown: false })
      return {
        id: row.id,
        ref: row.ref,
        staged: row.value,
        dirty: row.value.length > 0,
        saving: this.saving,
        configured: facts.configured,
        source: facts.source,
        writable: facts.writable,
        unknown: facts.unknown,
        refInvalid: !isValidCredentialRef(row.ref),
        refDuplicate: row.ref.length > 0 && (counts.get(row.ref) ?? 0) > 1,
      }
    })
  }

  /**
   * Add a row under the first unused default reference name.
   *
   * The default sequence (`TAVILY_API_KEY`, `TAVILY_API_KEY_2`, …) is the one an
   * existing single-key setup already uses, so the first added row matches the
   * reference an old entry resolves against.
   */
  addKey(): void {
    const rows = this.materializeKeys()
    rows.push({ id: this.nextKeyId(), ref: nextKeyRef(new Set(rows.map(row => row.ref))), value: '' })
    this.failed = false
    this.publish()
  }

  /**
   * Remove one row from the LIST. The stored credential is deliberately left in
   * place: deleting a secret is not something a row removal should do by surprise
   * (see `keys.removeHint`), and the value may still be used by another entry.
   * @param id - stable row identity ({@link KeyRowState.id}).
   */
  removeKey(id: string): void {
    const rows = this.materializeKeys()
    const index = rows.findIndex(row => row.id === id)
    if (index < 0) return
    rows.splice(index, 1)
    this.failed = false
    this.publish()
  }

  /**
   * Rename one row's reference. The staged literal stays with the row, so a
   * rename never makes the user retype a key they already entered.
   * @param id - stable row identity ({@link KeyRowState.id}).
   * @param ref - the reference name as typed (validated at Save, previewed now).
   */
  renameKey(id: string, ref: string): void {
    const row = this.materializeKeys().find(entry => entry.id === id)
    if (row === undefined) return
    row.ref = ref
    this.failed = false
    this.publish()
  }

  /**
   * Stage a literal for one row; the commit happens in `save()`.
   * @param id - stable row identity ({@link KeyRowState.id}).
   * @param value - the literal typed into the row (empty clears the staging).
   */
  editKeyValue(id: string, value: string): void {
    const row = this.materializeKeys().find(entry => entry.id === id)
    if (row === undefined) return
    row.value = value
    this.failed = false
    this.publish()
  }

  /** Stage a text edit for one field. */
  edit(field: string, text: string): void {
    this.staged.set(field, { kind: 'edit', text })
    this.failed = false
    this.publish()
  }

  /** Stage a clear: drop the user override so the field inherits the base layer. */
  clear(field: string): void {
    this.staged.set(field, { kind: 'clear' })
    this.failed = false
    this.publish()
  }

  /** Drop every staged edit (settings and keys) without touching the host. */
  discard(): void {
    this.staged.clear()
    // Facts are host answers, not edits, so they survive a discard: only the
    // staged row list and its literals are dropped.
    this.keyDraft = undefined
    this.failed = false
    this.publish()
  }

  /** Flush every staged edit to the host. */
  async save(): Promise<void> {
    // Re-entrancy guard: a second Save while the first is in flight would plan
    // the same drafts twice and race the revision fence.
    if (this.saving) return
    const plan = this.plannedWrites
    const keyPlan = this.buildKeyPlan()
    const keyWork = keyPlan.refused || keyPlan.refs !== undefined || keyPlan.values.length > 0
    if (plan.length === 0 && !keyWork) return

    // A refused draft refuses the whole save, key writes included: applying the
    // valid half would leave the document describing something nobody asked for.
    if (plan.some(write => write.kind === 'refused') || keyPlan.refused) {
      this.failed = true
      this.publish()
      return
    }

    this.saving = true
    this.failed = false
    this.publish()

    const written = new Set<string>()
    let clearedRefs = false
    try {
      // Sequential by design: every settings write is fenced by the revision it
      // read, so parallel writes would race each other's fence.
      for (const write of plan) {
        if (await this.apply(write)) written.add(write.field)
        else this.failed = true
      }
      // The reference list lands before the literals: a key that landed must
      // always be reachable from the list the document now holds.
      if (keyPlan.refs !== undefined) {
        if (await this.applyKeyRefs(keyPlan.refs)) clearedRefs = keyPlan.refs.kind === 'clear'
        else this.failed = true
      }
      for (const write of keyPlan.values) {
        if (await this.writeKeyValue(write)) this.clearKeyValue(write)
        else this.failed = true
      }
    } finally {
      // Drop only what this save planned: an edit staged while the writes were in
      // flight is the user's next change, not part of this one.
      for (const field of written) this.staged.delete(field)
      // A successful clear re-exposes the section's fallback row, so the draft
      // must yield to the section again — otherwise the empty list would stay
      // "dirty" forever against a list the host no longer holds.
      if (clearedRefs && this.keyDraft !== undefined && this.keyDraft.length === 0) {
        this.keyDraft = undefined
      }
      this.settleKeyDraft()
      this.saving = false
      this.publish()
    }
  }

  // ---- internals ----

  /**
   * Run one planned write and confirm the host kept it.
   *
   * The promise resolving only means the host accepted the call — the settings
   * surface re-reads its own state after a write — so the user layer is what
   * decides. `SettingsScope.set`/`unset` reject on transport errors, validation
   * refusals and revision conflicts; a rejection is a failed save, not an
   * exception for the caller to trip over.
   * @param write - one entry of the plan.
   * @returns whether the user layer now describes exactly this write.
   */
  private async apply(write: FieldWrite): Promise<boolean> {
    try {
      if (write.kind === 'set') await this.scope.set(write.field, write.value)
      else if (write.kind === 'clear') await this.scope.unset(write.field)
      else return false
    } catch {
      return false
    }
    return covers(this.scope.getSnapshot().user, write)
  }

  /**
   * Write the API-key reference list to the settings section.
   *
   * A non-empty list is stored as `apiKeyEnvs`; an empty list must be an `unset`,
   * because an empty override would mean "no reference at all" while the host's
   * rule is "empty falls back to `apiKeyEnv`".
   * @param write - the list write Save planned.
   * @returns whether the user layer now describes exactly this write.
   */
  private async applyKeyRefs(write: KeyRefsWrite): Promise<boolean> {
    try {
      if (write.kind === 'set') await this.scope.set('apiKeyEnvs', [...write.refs])
      else await this.scope.unset('apiKeyEnvs')
    } catch {
      return false
    }
    const layer = recordOf(this.scope.getSnapshot().user) ?? {}
    if (write.kind === 'clear') return !Object.hasOwn(layer, 'apiKeyEnvs')
    return Object.hasOwn(layer, 'apiKeyEnvs') && sameValue(layer['apiKeyEnvs'], write.refs)
  }

  /**
   * Commit one staged literal through the credentials domain.
   *
   * The promise resolving only means the domain accepted the call; the `describe`
   * re-read is what proves the reference resolves to a value, so an ANSWER saying
   * "still not configured" is a failed write (the host kept its old state) and the
   * draft stays. A read that cannot be made at all is a different thing: it says
   * nothing about the write, so the row turns `unknown` (honest about what is
   * known) while the accepted write is still treated as landed.
   * @param write - one staged literal.
   * @returns whether the write landed (see the read-failure case above).
   */
  private async writeKeyValue(write: KeyValueWrite): Promise<boolean> {
    try {
      await this.remote.credentials.set(write.ref, write.value)
    } catch {
      // A refused write is the CARD's failure (it surfaces through `shell.failed`);
      // it says nothing about what the host currently holds, so the read state and
      // its `unknown` flag stay untouched.
      return false
    }
    const facts = await this.readKeyFacts(write.ref)
    return facts === undefined || facts.configured
  }

  /**
   * Re-read one reference and keep the answer.
   *
   * A read failure keeps the last known facts but raises `unknown`, so the badge
   * stops presenting them as verified.
   * @param ref - the reference to read.
   * @returns the facts when the domain answered, else `undefined`.
   */
  private async readKeyFacts(ref: string): Promise<KeyFacts | undefined> {
    let response: Awaited<ReturnType<RemoteLike['credentials']['describe']>>
    try {
      response = await this.remote.credentials.describe([ref])
    } catch {
      this.markKeysUnknown([ref])
      return undefined
    }
    if (!response.ok) {
      this.markKeysUnknown([ref])
      return undefined
    }
    const view = response.value[ref]
    const facts: KeyFacts = {
      configured: view?.configured ?? false,
      source: view?.source,
      writable: view?.writable ?? true,
      unknown: false,
    }
    this.keyFacts.set(ref, facts)
    return facts
  }

  /**
   * Forget one row's literal after its write landed.
   *
   * The row is matched by identity AND by the value that was planned: a literal
   * typed while the write was in flight is the user's next change, not this one.
   * @param write - the literal that landed.
   */
  private clearKeyValue(write: KeyValueWrite): void {
    const row = this.keyDraft?.find(entry => entry.id === write.rowId)
    if (row === undefined || row.ref !== write.ref || row.value !== write.value) return
    row.value = ''
  }

  /**
   * Drop the staged row list once it matches what the section now holds and no
   * literal is left to write; the view then renders the section again.
   */
  private settleKeyDraft(): void {
    const draft = this.keyDraft
    if (draft === undefined || draft.some(row => row.value.length > 0)) return
    const saved = credentialRefsIn(this.scope.getSnapshot())
    if (sameStringList(draft.map(row => row.ref), saved)) this.keyDraft = undefined
  }

  /**
   * Read the reference facts the view does not already know.
   *
   * A failed read is non-fatal AND must not become an assertion: the last known
   * facts are kept and `unknown` is raised, so the badge reports "state unknown"
   * instead of claiming the reference is unconfigured. The credentials service
   * documents that refusal (`ok: false`) and a missing entry are both possible.
   * @param force - re-read every reference, even ones already answered.
   * @param only - restrict the read to these references (a single-ref refresh).
   */
  private async refreshKeys(force = false, only?: readonly string[]): Promise<void> {
    // Only references the DOCUMENT owns are worth a round trip. A reference that
    // merely sits in the staged draft (a row just added or a name being typed)
    // has no host value yet; describing it would spend one call per keystroke and
    // answer about a name that is not saved. Save turns those into section
    // references, and the following publish describes them normally.
    const sectionRefs = new Set(credentialRefsIn(this.scope.getSnapshot()))
    const refs = [...new Set(only ?? this.effectiveKeyRows().map(row => row.ref))]
      .filter(ref => isValidCredentialRef(ref) && sectionRefs.has(ref))
    const missing = force ? refs : refs.filter(ref => !this.keyFacts.has(ref))
    if (missing.length === 0) return
    // One token for the whole run: a newer read (or a rename) supersedes this one,
    // and its older answers must not overwrite the current rows.
    const token = ++this.keyReadToken
    for (let start = 0; start < missing.length; start += KEY_DESCRIBE_BATCH) {
      const batch = missing.slice(start, start + KEY_DESCRIBE_BATCH)
      let response: Awaited<ReturnType<RemoteLike['credentials']['describe']>>
      try {
        response = await this.remote.credentials.describe(batch)
      } catch {
        if (token !== this.keyReadToken) return
        this.markKeysUnknown(batch)
        continue
      }
      if (token !== this.keyReadToken) return
      if (!response.ok) {
        this.markKeysUnknown(batch)
        continue
      }
      for (const ref of batch) {
        const view = response.value[ref]
        this.keyFacts.set(ref, {
          configured: view?.configured ?? false,
          // Assigned rather than conditionally spread: an answer that omits the
          // layer (unconfigured) must CLEAR a previously reported one, or a stale
          // layer would keep explaining a read-only state that no longer applies.
          source: view?.source,
          writable: view?.writable ?? true,
          unknown: false,
        })
      }
    }
    this.publish()
  }

  /** Keep the last known facts, but stop presenting them as verified. */
  private markKeysUnknown(refs: readonly string[]): void {
    for (const ref of refs) {
      const previous = this.keyFacts.get(ref) ?? idleKeyFacts()
      this.keyFacts.set(ref, { ...previous, unknown: true })
    }
  }

  /** Re-read one reference after a `credentials/reference-updated` event. */
  private async reloadKey(ref: string): Promise<void> {
    // Deliberately NOT `delete` first: the previous facts must survive a failed
    // read so the badge can say "unknown" instead of resetting to "unconfigured".
    await this.refreshKeys(true, [ref])
  }

  /**
   * Freeze the section-derived rows into a draft so an edit has a list to mutate.
   *
   * The ids are the ones the view is already rendering (`base:<index>:<ref>`), so
   * an edit addressed by a rendered row id finds its row instead of missing it.
   * Renaming copies the object rather than re-deriving, so the id survives.
   * @returns the mutable draft (the same array on later calls).
   */
  private materializeKeys(): KeyRowDraft[] {
    if (this.keyDraft === undefined) this.keyDraft = this.effectiveKeyRows().map(row => ({ ...row }))
    return this.keyDraft
  }

  /** Mint a stable row id. */
  private nextKeyId(): string {
    this.keyIdSeq += 1
    return `key-${this.keyIdSeq}`
  }

  /**
   * The rows the view shows: a staged draft if one exists, else the section's
   * effective references (which is where a legacy one-key entry lands).
   * @returns the row drafts in rotation order.
   */
  private effectiveKeyRows(): readonly KeyRowDraft[] {
    if (this.keyDraft !== undefined) return this.keyDraft
    return credentialRefsIn(this.scope.getSnapshot())
      .map((ref, index) => ({ id: `base:${index}:${ref}`, ref, value: '' }))
  }

  /**
   * The key plane's share of Save.
   * @returns one reference-list write (when the list changed), the staged
   *   literals, and whether any row would be refused.
   */
  private buildKeyPlan(): KeySavePlan {
    const rows = this.keyRows()
    // One bad reference refuses the whole save: writing the valid rows would
    // leave the document describing a list nobody asked for (same rule as fields).
    if (rows.some(row => row.refInvalid || row.refDuplicate)) {
      return { refs: undefined, values: [], refused: true }
    }
    return {
      refs: this.keyRefsToWrite(rows),
      values: rows
        .filter(row => row.staged.length > 0)
        .map(row => ({ rowId: row.id, ref: row.ref, value: row.staged })),
      refused: false,
    }
  }

  /**
   * The list write Save would run, if the staged list differs from the section.
   * @param rows - the rendered rows (draft order is rotation order).
   * @returns the write, or `undefined` when the section already describes it.
   */
  private keyRefsToWrite(rows: readonly KeyRowState[]): KeyRefsWrite | undefined {
    // No draft means the view is derived from the section already.
    if (this.keyDraft === undefined) return undefined
    const refs = rows.map(row => row.ref)
    if (sameStringList(refs, credentialRefsIn(this.scope.getSnapshot()))) return undefined
    return refs.length === 0 ? { kind: 'clear' } : { kind: 'set', refs }
  }

  /** Whether the key plane has staged work (a changed list or a typed literal). */
  private keyDirty(): boolean {
    const draft = this.keyDraft
    if (draft === undefined) return false
    if (draft.some(row => row.value.length > 0)) return true
    return !sameStringList(draft.map(row => row.ref), credentialRefsIn(this.scope.getSnapshot()))
  }

  /** Whether a key reference name would be refused at Save. */
  private keyInvalid(): boolean {
    return this.keyRows().some(row => row.refInvalid || row.refDuplicate)
  }

  /**
   * Turn the staged map into the writes Save will run, in staging order.
   * @returns one entry per staged field: a concrete write, or a refusal.
   */
  private buildPlan(): FieldWrite[] {
    const writes: FieldWrite[] = []
    for (const [field, staged] of this.staged) {
      if (staged.kind === 'clear' || staged.text === '') {
        // Empty text means "inherit the base layer". It must go through
        // `unset` — a merge patch skips `undefined`, so `set(field, undefined)`
        // would silently keep the existing override.
        writes.push({ kind: 'clear', field })
        continue
      }
      const spec = fieldSpec(field)
      if (!isValidDraft(spec, staged.text)) {
        writes.push({ kind: 'refused', field })
        continue
      }
      writes.push({ kind: 'set', field, value: coerceDraft(spec, staged.text) })
    }
    return writes
  }

  /** Build the card-wide projection from the current plan and snapshot. */
  private buildShell(): CardShell {
    const snapshot = this.scope.getSnapshot()
    return {
      status: snapshot.status === 'ready'
        ? 'ready'
        : snapshot.status === 'unavailable' ? 'unavailable' : 'loading',
      available: snapshot.status === 'ready',
      writable: snapshot.writable,
      // The key list lives outside `staged` but is the same kind of pending work:
      // Discard must undo it and Save must not ignore it.
      dirty: this.plannedWrites.length > 0 || this.keyDirty(),
      invalid: this.plannedWrites.some(write => write.kind === 'refused') || this.keyInvalid(),
      saving: this.saving,
      failed: this.failed,
    }
  }

  /** Recompute the projection, then wake the subscribers. */
  private publish(): void {
    // A draft that no longer differs from the section is not a draft: dropping it
    // keeps a later host-side list update visible (the draft would otherwise pin
    // the rows a no-op edit materialized).
    this.settleKeyDraft()
    this.plannedWrites = this.buildPlan()
    this.shellState = this.buildShell()
    for (const listener of this.listeners) listener()
    // A reference that just appeared (added row, renames, a snapshot from the
    // host) has no facts yet; `refreshKeys` is a no-op once every row is known.
    void this.refreshKeys()
  }
}

/**
 * Whether a user layer now describes exactly one write.
 * @param user - the snapshot's raw user layer.
 * @param write - the write that was just attempted.
 * @returns whether the host kept it.
 */
function covers(user: unknown, write: FieldWrite): boolean {
  const layer = recordOf(user) ?? {}
  if (write.kind === 'clear') return !Object.hasOwn(layer, write.field)
  if (write.kind === 'set') return Object.hasOwn(layer, write.field) && sameValue(layer[write.field], write.value)
  return false
}

/** Compare a written value with what the host reports (arrays compare by content). */
function sameValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) return JSON.stringify(left) === JSON.stringify(right)
  return left === right
}

// ---- Draft rules (pure) ----

/** The host schema's `YYYY_MM_DD` shape (see `YYYY_MM_DD` in `../index.ts`). */
const YYYY_MM_DD = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * Whether a draft is a real calendar day in `YYYY-MM-DD` form.
 *
 * The pattern alone is not enough: `2026-02-31` and `2026-13-01` match it and the
 * host's `z.string().pattern(...)` would accept them, but Tavily's API and the
 * host's own date comparison both expect a date that exists. The round trip
 * through `Date.UTC` is the "exists" check — a normalised overflow (Feb 31 →
 * Mar 3) shows up as a different month/day.
 * @param text - the draft.
 * @returns whether it is a well-formed existing date.
 */
function isCalendarDate(text: string): boolean {
  const match = YYYY_MM_DD.exec(text)
  if (match === null) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const parsed = new Date(Date.UTC(year, month - 1, day))
  return parsed.getUTCFullYear() === year
    && parsed.getUTCMonth() === month - 1
    && parsed.getUTCDate() === day
}

/**
 * Whether a draft may be written.
 *
 * Empty means "inherit the base layer", which is always valid: clearing a field
 * is how a deployment returns to the schema default.
 * @param spec - the field's rules.
 * @param text - the draft.
 * @returns whether Save may send it.
 */
export function isValidDraft(spec: FieldSpec, text: string): boolean {
  if (text === '') return true
  // A declared format is checked before `kind`: it mirrors a host-schema
  // constraint, and a draft the host would refuse must never reach Save.
  if (spec.format === 'date' && !isCalendarDate(text)) return false
  switch (spec.kind) {
    case 'text':
    case 'textlist':
    case 'boolean':
      return true
    case 'select':
      return spec.options === undefined || spec.options.includes(text)
    case 'number': {
      if (!/^-?\d+$/.test(text)) return false
      const value = Number(text)
      return Number.isInteger(value)
        && (spec.min === undefined || value >= spec.min)
        && (spec.max === undefined || value <= spec.max)
    }
  }
}

/**
 * Convert a valid draft into the value the settings section stores.
 * @param spec - the field's rules.
 * @param text - the draft (must satisfy {@link isValidDraft}).
 * @returns the JSON value to write; `undefined` for an empty draft, which the
 *   plan turns into a clear rather than a write.
 */
export function coerceDraft(spec: FieldSpec, text: string): unknown {
  if (text === '') return undefined
  switch (spec.kind) {
    case 'number':
      return Number(text)
    case 'boolean':
      return text === 'true'
    case 'textlist':
      return text.split(',').map(part => part.trim()).filter(part => part.length > 0)
    case 'text':
    case 'select':
      return text
  }
}

/**
 * The draft text a boolean control stages, so the `'true'`/`'false'` wire form
 * lives in this module rather than in the view's event handlers.
 * @param value - the control's checked state.
 * @returns the draft text.
 */
export function booleanText(value: boolean): string {
  return value ? 'true' : 'false'
}

/**
 * Render a settings value as control text.
 * @param value - a resolved/user-layer field value.
 * @returns its text form (`''` for values a text control cannot show).
 */
export function stringOf(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string').join(', ')
  return ''
}

/**
 * The credential reference the section resolves against when the key list is empty.
 * @param snapshot - the current settings snapshot.
 * @returns the declared reference, else the built-in default.
 */
export function credentialRefIn(snapshot: ConfigSnapshot): string {
  const declared = recordOf(snapshot.value)?.['apiKeyEnv']
  return typeof declared === 'string' && declared.length > 0 ? declared : TAVILY_API_KEY_ENV
}

/**
 * The references the section's key list resolves to, in rotation order.
 *
 * Mirrors the host's rule exactly: a non-empty `apiKeyEnvs` wins over the legacy
 * single `apiKeyEnv`; an empty array falls back to it. That is why an old one-key
 * configuration opens as exactly one row instead of an empty list.
 * @param snapshot - the current settings snapshot.
 * @returns the effective list, never empty (the fallback reference is always one row).
 */
export function credentialRefsIn(snapshot: ConfigSnapshot): string[] {
  const declared = recordOf(snapshot.value)?.['apiKeyEnvs']
  if (Array.isArray(declared)) {
    const refs = declared.filter((item): item is string => typeof item === 'string' && item.length > 0)
    if (refs.length > 0) return refs
  }
  return [credentialRefIn(snapshot)]
}

/**
 * Whether a reference name may be written.
 * @param ref - the draft reference name.
 * @returns whether it is a POSIX identifier, the only shape the credential seam
 *   accepts (the host validates the whole list before activation).
 */
export function isValidCredentialRef(ref: string): boolean {
  return POSIX_IDENTIFIER.test(ref)
}

/**
 * The default reference name for a new row.
 *
 * The first row reuses `TAVILY_API_KEY` — the reference an existing single-key
 * setup resolves against — and later rows continue `_2`, `_3`, … past any name the
 * list already uses.
 * @param used - reference names already present in the list.
 * @returns the first unused default name.
 */
export function nextKeyRef(used: ReadonlySet<string>): string {
  if (!used.has(TAVILY_API_KEY_ENV)) return TAVILY_API_KEY_ENV
  let index = 2
  while (used.has(`${TAVILY_API_KEY_ENV}_${index}`)) index += 1
  return `${TAVILY_API_KEY_ENV}_${index}`
}

/**
 * Compare two reference lists, order included.
 *
 * Rotation order is meaningful, so `[A, B]` and `[B, A]` are different lists
 * rather than the same set.
 * @param left - first list.
 * @param right - second list.
 * @returns whether they hold the same references in the same order.
 */
function sameStringList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

/**
 * Extract a credential reference from a remote event payload.
 * @param payload - the event payload (a ref string, or `{ref}` on older builds).
 * @returns the reference, or `undefined` when the payload carries none.
 */
export function credentialRefOf(payload: unknown): string | undefined {
  if (typeof payload === 'string') return payload
  if (payload !== null && typeof payload === 'object' && 'ref' in payload) {
    const value = (payload as { ref?: unknown }).ref
    if (typeof value === 'string') return value
  }
  return undefined
}

/**
 * Narrow a snapshot layer to a field map.
 * @param value - a snapshot layer.
 * @returns the layer as a record, or `undefined` when it is not one.
 */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}
