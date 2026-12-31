import type { PracticeContextWire } from '../contracts/generated/responses.types';
import { GatewayError, isProjectionConflict } from '../contracts/gateway-v1';
import { errorMessage, isRecord } from '../projection/readers';
import type { GatewayRecoveryState } from './gateway-recovery';

export type PracticeItem = PracticeContextWire['items'][number];

export type VerificationPhase = 'editing' | 'previewing' | 'submitting' | 'refused' | 'uncertain';

export interface VerificationFields {
  method: string;
  sourceId: string;
  materialRelpath: string;
  page: string;
  quote: string;
}

export interface VerificationBinding {
  readonly source_id: string;
  readonly material_relpath: string;
  readonly page: number;
  readonly quote: string;
}

export interface PreparedVerification {
  readonly snapshotId: string;
  readonly noteRevision: number;
  readonly practiceIndexRevision: number;
  readonly contentSha256: string;
  readonly expectedOldJson: string;
  readonly record: Readonly<Record<string, unknown>>;
  readonly binding: VerificationBinding | null;
  readonly methodTitle: string;
  readonly recordedNow: string;
  readonly sourceMatched: boolean;
}

export interface VerificationIdentity {
  readonly requestId: string;
  readonly idempotencyKey: string;
}

export type PracticeGatewaySettlement =
  | {
    readonly kind: 'confirmed';
    readonly requestId: string;
    readonly idempotencyKey: string;
    readonly capability?: string;
  }
  | {
    readonly kind: 'settled-without-confirmation';
    readonly message?: string;
  };

export interface ItemFormState {
  open: boolean;
  fields: VerificationFields;
  attempted: boolean;
  draftBannerDismissed: boolean;
  phase: VerificationPhase;
  prepared: PreparedVerification | null;
  reviewSummary: PreparedVerification | null;
  pendingIdentity: VerificationIdentity | null;
  staleWarning: string | null;
  feedback: string;
  outcome: string;
  uncertainDetail: string | null;
  draftBaselineSha256: string | null;
  draftBaselineStoredRowJson: string | null;
  removed: boolean;
  lastItem: PracticeItem | null;
  reconcileDeferred: boolean;
  /** #29: the last refusal was a projection conflict, so recovery must rebuild the views first. */
  refusedStale?: boolean;
}

export interface NotePracticeState {
  readonly noteId: string;
  context: PracticeContextWire | null;
  contextUnavailable: boolean;
  loading: boolean;
  loadingRecorded: boolean;
  loadingSnapshotId: string | null;
  activeLoadPromise: Promise<void> | null;
  loadGeneration: number;
  loadError: string | null;
  loadErrorAfterRecord: boolean;
  /**
   * #29: the load failed because the projection is behind the canonical files
   * (Core STALE_SNAPSHOT, or a stale/missing store snapshot). Retrying with the
   * same store snapshot repeats the refusal, so recovery rebuilds views first.
   */
  loadErrorStale: boolean;
  /** True while `refreshAndReload` rebuilds the views before retrying. */
  refreshing: boolean;
  recordedNotice: boolean;
  pendingFocusItemId: string | null;
  selectedQuestion: string | null;
  skippedOpen: boolean;
  submittingItemId: string | null;
  readonly forms: Map<string, ItemFormState>;
}

export interface PracticeSessionHost {
  readonly store: { readonly snapshotId: string | null; readonly stale: boolean };
  readonly gateway: {
    readonly isBusy: boolean;
    practiceContext(noteId: string, expectedSnapshot: string): Promise<PracticeContextWire>;
    recordPracticeVerification(
      record: Readonly<Record<string, unknown>>,
      context: PracticeContextWire,
      identity?: VerificationIdentity,
    ): Promise<unknown>;
  };
  readonly newVerificationIdentity?: () => VerificationIdentity;
  /**
   * #29: rebuild the projection (`generate`) and reload the store, so the next
   * read carries a current snapshot. Throws when the rebuild fails.
   */
  readonly refreshProjection?: () => Promise<void>;
  readonly recoveryBlocked: () => boolean;
  readonly gatewayRecoveryState: () => GatewayRecoveryState;
  readonly mutate: <T>(action: () => T | PromiseLike<T>) => Promise<T>;
  readonly isLifecycleActive: () => boolean;
  readonly isElementMounted: (element: HTMLElement | null | undefined) => boolean;
}

export interface LoadNoteOptions {
  readonly recorded?: boolean;
  readonly force?: boolean;
  readonly focusItemId?: string;
}

interface Subscriber {
  readonly noteId: string;
  readonly element: HTMLElement;
  readonly token: object;
  readonly onSync: () => void;
}

function emptyFields(): VerificationFields {
  return {
    method: '',
    sourceId: '',
    materialRelpath: '',
    page: '',
    quote: '',
  };
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function hasDraftValues(fields: VerificationFields): boolean {
  return Boolean(
    fields.method
    || fields.sourceId
    || fields.materialRelpath
    || fields.page
    || fields.quote.trim(),
  );
}

function createFormState(item?: PracticeItem): ItemFormState {
  return {
    open: false,
    fields: emptyFields(),
    attempted: false,
    draftBannerDismissed: false,
    phase: 'editing',
    prepared: null,
    reviewSummary: null,
    pendingIdentity: null,
    staleWarning: null,
    feedback: '',
    outcome: '',
    uncertainDetail: null,
    draftBaselineSha256: item?.content_sha256 ?? null,
    draftBaselineStoredRowJson: item ? canonicalJson(item.stored_row ?? null) : null,
    removed: false,
    lastItem: item ?? null,
    reconcileDeferred: false,
  };
}

let fallbackIdentityCounter = 0;

function fallbackVerificationIdentity(): VerificationIdentity {
  fallbackIdentityCounter += 1;
  const requestId = `req-practice-verification-record-${Date.now()}-${fallbackIdentityCounter}`;
  return { requestId, idempotencyKey: `idem-${requestId}` };
}

/**
 * Per-load working store for Practice item loading, drafts, previews, and
 * submission phases. Lives only for the active plugin load (`onunload()` clears
 * it) and never persists unsubmitted forms to `data.json`.
 */
export class PracticeSessionStore {
  private readonly notes = new Map<string, NotePracticeState>();
  private readonly subscribers = new Set<Subscriber>();

  constructor(private readonly host: PracticeSessionHost) {}

  noteState(noteId: string): NotePracticeState {
    let state = this.notes.get(noteId);
    if (!state) {
      state = {
        noteId,
        context: null,
        contextUnavailable: false,
        loading: false,
        loadingRecorded: false,
        loadingSnapshotId: null,
        activeLoadPromise: null,
        loadGeneration: 0,
        loadError: null,
        loadErrorAfterRecord: false,
        loadErrorStale: false,
        refreshing: false,
        recordedNotice: false,
        pendingFocusItemId: null,
        selectedQuestion: null,
        skippedOpen: false,
        submittingItemId: null,
        forms: new Map(),
      };
      this.notes.set(noteId, state);
    }
    return state;
  }

  formState(noteId: string, item: PracticeItem): ItemFormState {
    const state = this.noteState(noteId);
    let form = state.forms.get(item.item_id);
    if (!form) {
      form = createFormState(item);
      state.forms.set(item.item_id, form);
    } else if (!form.removed) {
      form.lastItem = item;
      if (form.draftBaselineSha256 === null) {
        form.draftBaselineSha256 = item.content_sha256;
        form.draftBaselineStoredRowJson = canonicalJson(item.stored_row ?? null);
      }
    }
    return form;
  }

  subscribe(noteId: string, element: HTMLElement, token: object, onSync: () => void): () => void {
    const subscriber: Subscriber = { noteId, element, token, onSync };
    this.subscribers.add(subscriber);
    return () => {
      this.subscribers.delete(subscriber);
    };
  }

  private notify(noteId: string, excludeToken?: object): void {
    if (!this.host.isLifecycleActive()) return;
    for (const subscriber of [...this.subscribers]) {
      if (!this.host.isElementMounted(subscriber.element)) {
        this.subscribers.delete(subscriber);
        continue;
      }
      if (subscriber.noteId !== noteId || subscriber.token === excludeToken) continue;
      subscriber.onSync();
    }
  }

  isRecoveryUncertain(): boolean {
    return this.host.recoveryBlocked() || this.host.gatewayRecoveryState().kind !== 'clear';
  }

  private hasSubmittingItem(state: NotePracticeState): boolean {
    if (state.submittingItemId !== null) return true;
    for (const form of state.forms.values()) {
      if (form.phase === 'submitting') return true;
    }
    return false;
  }

  /**
   * Synchronize a note with `store.snapshotId` / `store.stale` before a view
   * renders. Invalidates stale previews immediately and triggers a deduplicated
   * refresh if a loaded context fell behind an unrelated canonical mutation.
   */
  prepareRender(noteId: string): void {
    const state = this.noteState(noteId);
    if (this.hasSubmittingItem(state)) return;

    if (!this.isRecoveryUncertain()) {
      for (const form of state.forms.values()) {
        if (form.phase === 'uncertain') {
          this.unlockUncertainForm(
            form,
            'Gateway recovery settled without confirming this verification; review and preview before recording.',
          );
        }
      }
    }

    const currentSnapshot = this.host.store.snapshotId;
    const storeStale = this.host.store.stale;
    const contextStale = Boolean(
      state.context
      && (storeStale || !currentSnapshot || state.context.snapshot_id !== currentSnapshot),
    );
    if (!contextStale) return;

    for (const form of state.forms.values()) {
      form.prepared = null;
      if (form.phase === 'previewing') {
        form.phase = 'editing';
        form.outcome = '';
      }
    }

    if (storeStale || !currentSnapshot) {
      state.contextUnavailable = true;
      state.loadError = 'Rebuild the current views before reviewing practice.';
      state.loadErrorAfterRecord = false;
      state.loadErrorStale = true;
      return;
    }

    // A render triggered by a failed read must not retry the same snapshot.
    const failedHere = state.loadError !== null && state.loadingSnapshotId === currentSnapshot;
    if (!state.loading && !state.refreshing && !failedHere) {
      void this.loadNote(noteId, { force: false });
    }
  }

  /** True when the host can rebuild the views for `refreshAndReload`. */
  get canRefreshProjection(): boolean {
    return typeof this.host.refreshProjection === 'function';
  }

  /**
   * #29 recovery after a stale-snapshot refusal: rebuild the views, reload the
   * store, then load once against the new snapshot. The snapshot guard stays:
   * nothing is submitted or replayed, drafts are kept, and a load that is
   * still stale stops with an explanation instead of looping.
   */
  async refreshAndReload(noteId: string): Promise<void> {
    const state = this.noteState(noteId);
    const refresh = this.host.refreshProjection;
    if (!refresh || state.refreshing || state.loading || this.hasSubmittingItem(state)) return;
    state.refreshing = true;
    this.notify(noteId);
    try {
      await refresh();
    } catch (error: unknown) {
      state.refreshing = false;
      if (!this.host.isLifecycleActive() || this.notes.get(noteId) !== state) return;
      state.loadError = `The views could not be rebuilt: ${errorMessage(error)} Open Diagnostics for details.`;
      state.loadErrorStale = true;
      state.loadErrorAfterRecord = false;
      this.notify(noteId);
      return;
    }
    // Hand off directly. loadNote sets loading before notifying synchronous subscribers.
    state.refreshing = false;
    if (!this.host.isLifecycleActive() || this.notes.get(noteId) !== state) return;
    await this.loadNote(noteId, { force: true });
    if (state.loadError !== null && state.loadErrorStale) {
      state.loadError = 'The study records changed again while the views were rebuilt. '
        + 'Wait until other LearningOS work finishes, then refresh again.';
      this.notify(noteId);
    }
  }

  async loadNote(noteId: string, options: LoadNoteOptions = {}): Promise<void> {
    const state = this.noteState(noteId);
    const snapshot = this.host.store.snapshotId;
    const recorded = Boolean(options.recorded);
    const force = Boolean(options.force || recorded);

    if (
      !force
      && state.loading
      && state.loadingSnapshotId === snapshot
      && state.activeLoadPromise
    ) {
      return state.activeLoadPromise;
    }

    const gen = ++state.loadGeneration;
    state.loading = true;
    state.loadingRecorded = recorded;
    state.loadingSnapshotId = snapshot;
    if (!recorded) {
      state.recordedNotice = false;
      state.pendingFocusItemId = null;
    }
    this.notify(noteId);

    const task = (async () => {
      try {
        if (!snapshot || this.host.store.stale) {
          throw new Error('Rebuild the current views before reviewing practice.');
        }
        const context = await this.host.gateway.practiceContext(noteId, snapshot);
        if (!this.host.isLifecycleActive() || gen !== state.loadGeneration) return;
        if (this.host.store.snapshotId !== snapshot || this.host.store.stale) {
          throw new Error('The LearningOS snapshot changed. Reload practice items.');
        }
        this.reconcileContext(state, context);
        state.context = context;
        state.contextUnavailable = false;
        state.loadError = null;
        state.loadErrorAfterRecord = false;
        state.loadErrorStale = false;
        state.recordedNotice = recorded;
        if (recorded) state.pendingFocusItemId = options.focusItemId ?? '';
      } catch (error: unknown) {
        if (!this.host.isLifecycleActive() || gen !== state.loadGeneration) return;
        for (const form of state.forms.values()) {
          if (form.phase === 'submitting') continue;
          form.prepared = null;
          if (form.phase === 'previewing') form.phase = 'editing';
        }
        state.contextUnavailable = state.context !== null;
        state.loadError = errorMessage(error);
        state.loadErrorStale = isProjectionConflict(error)
          || this.host.store.stale
          || !this.host.store.snapshotId;
        state.loadErrorAfterRecord = recorded;
        state.recordedNotice = recorded;
        state.pendingFocusItemId = null;
      } finally {
        if (gen === state.loadGeneration) {
          state.loading = false;
          state.loadingRecorded = false;
          state.activeLoadPromise = null;
          this.notify(noteId);
        }
      }
    })();

    state.activeLoadPromise = task;
    return task;
  }

  private unlockUncertainForm(form: ItemFormState, defaultWarning: string): void {
    form.phase = 'editing';
    form.prepared = null;
    form.pendingIdentity = null;
    form.uncertainDetail = null;
    form.outcome = '';
    form.feedback = '';
    if (!form.staleWarning) form.staleWarning = defaultWarning;
  }

  /**
   * Reconcile any uncertain Practice forms after authoritative Gateway
   * settlement, even when the canonical snapshot did not change. Only an exact
   * confirmation-identity match establishes that the original verification
   * succeeded; every other settlement unlocks the draft for fresh review.
   */
  noteGatewaySettlement(settlement: PracticeGatewaySettlement): void {
    if (!this.host.isLifecycleActive() || this.isRecoveryUncertain()) return;

    const defaultWarning = settlement.kind === 'settled-without-confirmation' && settlement.message
      ? `Gateway recovery settled without recording: ${settlement.message} Review and preview before recording.`
      : 'Gateway recovery settled without confirming this verification; review and preview before recording.';

    for (const state of this.notes.values()) {
      let matchedItemId: string | null = null;
      let unlockedAny = false;

      for (const [itemId, form] of [...state.forms.entries()]) {
        if (form.phase !== 'uncertain') continue;
        const identity = form.pendingIdentity;
        const confirmedThisForm = settlement.kind === 'confirmed'
          && identity !== null
          && identity.requestId === settlement.requestId
          && identity.idempotencyKey === settlement.idempotencyKey;
        if (confirmedThisForm) {
          matchedItemId = itemId;
          state.forms.delete(itemId);
        } else {
          this.unlockUncertainForm(form, defaultWarning);
          unlockedAny = true;
        }
      }

      if (matchedItemId !== null) {
        void this.loadNote(state.noteId, {
          recorded: true,
          force: true,
          focusItemId: matchedItemId,
        });
        continue;
      }

      if (!unlockedAny) continue;
      if (state.context && (this.host.store.stale || !this.host.store.snapshotId)) {
        state.contextUnavailable = true;
        this.notify(state.noteId);
      } else if (
        state.context
        && this.host.store.snapshotId
        && state.context.snapshot_id !== this.host.store.snapshotId
        && !state.loading
        && !state.refreshing
      ) {
        void this.loadNote(state.noteId, { force: false });
      } else {
        this.notify(state.noteId);
      }
    }
  }

  private reconcileContext(
    state: NotePracticeState,
    nextContext: PracticeContextWire,
  ): void {
    const byId = new Map(nextContext.items.map((item) => [item.item_id, item]));
    if (state.selectedQuestion && !byId.has(state.selectedQuestion)) state.selectedQuestion = null;
    const clearUncertain = !this.isRecoveryUncertain();
    for (const [itemId, form] of [...state.forms.entries()]) {
      if (form.phase === 'submitting') {
        form.reconcileDeferred = true;
        continue;
      }
      this.reconcileItemForm(state, itemId, form, byId.get(itemId) ?? null, clearUncertain);
    }
  }

  private reconcileItemForm(
    state: NotePracticeState,
    itemId: string,
    form: ItemFormState,
    nextItem: PracticeItem | null,
    clearUncertain = false,
  ): void {
    form.prepared = null;
    if (clearUncertain && form.phase === 'uncertain') {
      this.unlockUncertainForm(
        form,
        'Gateway recovery settled without confirming this verification; review and preview before recording.',
      );
    }
    if (!nextItem) {
      if (hasDraftValues(form.fields)) {
        form.removed = true;
        if (form.phase !== 'uncertain') form.phase = 'editing';
        form.staleWarning = 'This exercise was removed from the note and cannot be verified.';
      } else {
        state.forms.delete(itemId);
      }
      return;
    }

    form.removed = false;
    form.lastItem = nextItem;
    const nextStoredJson = canonicalJson(nextItem.stored_row ?? null);
    const activeDraft = hasDraftValues(form.fields);

    if (!activeDraft && form.phase !== 'uncertain') {
      form.draftBaselineSha256 = nextItem.content_sha256;
      form.draftBaselineStoredRowJson = nextStoredJson;
      form.staleWarning = null;
      form.phase = 'editing';
      form.outcome = '';
      return;
    }

    const hashChanged = form.draftBaselineSha256 !== null
      && form.draftBaselineSha256 !== nextItem.content_sha256;
    const rowChanged = form.draftBaselineStoredRowJson !== null
      && form.draftBaselineStoredRowJson !== nextStoredJson;

    if (form.phase !== 'uncertain') {
      if (form.phase === 'previewing' || hashChanged || rowChanged) {
        form.phase = 'editing';
        form.outcome = '';
      }
    }

    if (hashChanged) {
      form.staleWarning = "This item's text changed since you started drafting; review before previewing.";
    } else if (rowChanged) {
      form.staleWarning = 'The stored verification record changed; review before previewing.';
    }

    form.draftBaselineSha256 = nextItem.content_sha256;
    form.draftBaselineStoredRowJson = nextStoredJson;
  }

  /** One answer-free prompt per bank. Selection is independent of every verification draft. */
  selectQuestion(noteId: string, item: PracticeItem | null, sourceToken: object): void {
    const state = this.noteState(noteId);
    if (item && !state.context?.items.includes(item)) return;
    if (state.selectedQuestion === (item?.item_id ?? null)) return;
    state.selectedQuestion = item?.item_id ?? null;
    this.notify(noteId, sourceToken);
  }

  setSkippedOpen(noteId: string, open: boolean, sourceToken?: object): void {
    const state = this.noteState(noteId);
    if (state.skippedOpen === open) return;
    state.skippedOpen = open;
    this.notify(noteId, sourceToken);
  }

  setFormOpen(noteId: string, item: PracticeItem, open: boolean, sourceToken?: object): boolean {
    const form = this.formState(noteId, item);
    if (!open && form.phase === 'submitting') return false;
    form.open = open;
    if (!open) form.draftBannerDismissed = false;
    this.notify(noteId, sourceToken);
    return true;
  }

  updateFields(
    noteId: string,
    item: PracticeItem,
    patch: Partial<VerificationFields>,
    options: { clearFeedback?: boolean; attempted?: boolean; sourceToken?: object } = {},
  ): void {
    const form = this.formState(noteId, item);
    if (form.phase === 'submitting' || form.phase === 'uncertain') return;
    Object.assign(form.fields, patch);
    form.draftBannerDismissed = true;
    if (options.clearFeedback !== false) form.feedback = '';
    if (options.attempted !== undefined) form.attempted = options.attempted;
    form.staleWarning = null;
    if (form.phase === 'refused') {
      form.phase = 'editing';
      form.outcome = '';
    }
    this.notify(noteId, options.sourceToken);
  }

  preparePreview(
    noteId: string,
    item: PracticeItem,
    prepared: PreparedVerification,
    sourceToken?: object,
  ): void {
    const state = this.noteState(noteId);
    const form = this.formState(noteId, item);
    if (form.phase === 'submitting' || form.phase === 'uncertain' || form.removed || state.contextUnavailable) {
      return;
    }
    form.attempted = true;
    form.feedback = '';
    form.outcome = '';
    form.staleWarning = null;
    form.uncertainDetail = null;
    form.prepared = prepared;
    form.reviewSummary = prepared;
    form.phase = 'previewing';
    form.draftBaselineSha256 = item.content_sha256;
    form.draftBaselineStoredRowJson = canonicalJson(item.stored_row ?? null);
    this.notify(noteId, sourceToken);
  }

  returnToEdit(noteId: string, item: PracticeItem, sourceToken?: object): boolean {
    const form = this.formState(noteId, item);
    if (form.phase === 'submitting' || form.phase === 'uncertain') return false;
    form.phase = 'editing';
    form.prepared = null;
    form.outcome = '';
    this.notify(noteId, sourceToken);
    return true;
  }

  discardDraft(noteId: string, item: PracticeItem, sourceToken?: object): boolean {
    const state = this.noteState(noteId);
    const form = this.formState(noteId, item);
    if (form.phase === 'submitting') return false;
    if (form.removed) {
      state.forms.delete(item.item_id);
      this.notify(noteId);
      return true;
    }
    form.fields = emptyFields();
    form.attempted = false;
    form.draftBannerDismissed = false;
    form.phase = 'editing';
    form.prepared = null;
    form.reviewSummary = null;
    form.pendingIdentity = null;
    form.staleWarning = null;
    form.outcome = '';
    form.uncertainDetail = null;
    form.feedback = 'Draft discarded.';
    form.removed = false;
    form.draftBaselineSha256 = item.content_sha256;
    form.draftBaselineStoredRowJson = canonicalJson(item.stored_row ?? null);
    this.notify(noteId, sourceToken);
    return true;
  }

  consumePendingFocus(noteId: string): string | null {
    const state = this.noteState(noteId);
    const itemId = state.pendingFocusItemId;
    if (itemId === null) return null;
    state.pendingFocusItemId = null;
    return itemId;
  }

  /**
   * Synchronously validate local submission admission before any async write
   * starts so a rejected attempt never transitions to submitting state.
   */
  submitVerification(noteId: string, item: PracticeItem, sourceToken?: object): Promise<void> {
    const state = this.noteState(noteId);
    const form = this.formState(noteId, item);
    const prepared = form.prepared;
    const context = state.context;
    if (
      !prepared
      || !context
      || form.phase === 'submitting'
      || form.phase === 'uncertain'
      || form.removed
      || state.contextUnavailable
    ) {
      return Promise.resolve();
    }

    if (state.submittingItemId !== null) {
      form.outcome = 'Wait for the active verification in this note to finish before recording.';
      this.notify(noteId, sourceToken);
      return Promise.resolve();
    }

    if (this.isRecoveryUncertain()) {
      form.phase = 'uncertain';
      form.prepared = null;
      form.pendingIdentity = null;
      form.uncertainDetail = 'Gateway recovery has an unresolved write.';
      form.outcome = 'Outcome unconfirmed — do not re-submit. Open Diagnostics → Gateway recovery to check or settle the pending write.';
      this.notify(noteId);
      return Promise.resolve();
    }

    if (
      this.host.store.stale
      || !this.host.store.snapshotId
      || this.host.store.snapshotId !== prepared.snapshotId
      || context.snapshot_id !== prepared.snapshotId
    ) {
      form.phase = 'refused';
      form.prepared = null;
      form.pendingIdentity = null;
      form.outcome = 'Not recorded: The LearningOS snapshot changed before recording. Reload practice items and preview again.';
      this.notify(noteId);
      return Promise.resolve();
    }

    const queued = this.host.gateway.isBusy;
    const identity = this.host.newVerificationIdentity?.() ?? fallbackVerificationIdentity();
    form.phase = 'submitting';
    form.pendingIdentity = identity;
    form.reconcileDeferred = false;
    form.outcome = queued
      ? 'Queued behind the running LearningOS write…'
      : (prepared.sourceMatched ? 'Checking the evidence and recording…' : 'Recording verification…');
    state.submittingItemId = item.item_id;
    state.recordedNotice = false;
    this.notify(noteId, sourceToken);

    return this.executeVerification(noteId, item, prepared, context, identity);
  }

  private async executeVerification(
    noteId: string,
    item: PracticeItem,
    prepared: PreparedVerification,
    context: PracticeContextWire,
    identity: VerificationIdentity,
  ): Promise<void> {
    const state = this.noteState(noteId);
    const form = this.formState(noteId, item);
    try {
      await this.host.mutate(
        () => this.host.gateway.recordPracticeVerification(prepared.record, context, identity),
      );
    } catch (error: unknown) {
      if (!this.host.isLifecycleActive()) return;
      state.submittingItemId = null;
      const uncertain = this.isRecoveryUncertain()
        || (error instanceof GatewayError
          && (error.gatewayCode === 'RECOVERY_BLOCKED'
            || error.gatewayCode === 'PROJECTION_FAILED'
            || error.gatewayCode === 'RECOVERY_REQUIRED'));
      const deferred = form.reconcileDeferred;
      form.reconcileDeferred = false;
      if (uncertain) {
        form.phase = 'uncertain';
        form.prepared = null;
        form.pendingIdentity = identity;
        form.uncertainDetail = errorMessage(error);
        form.outcome = 'Outcome unconfirmed — do not re-submit. Open Diagnostics → Gateway recovery to check or settle the pending write.';
      } else if (isProjectionConflict(error)) {
        form.phase = 'refused';
        form.prepared = null;
        form.pendingIdentity = null;
        form.refusedStale = true;
        form.outcome = `Not recorded: ${errorMessage(error)} Reload practice items and preview again before recording.`;
      } else {
        form.phase = 'refused';
        form.pendingIdentity = null;
        form.refusedStale = false;
        form.outcome = `Not recorded: ${errorMessage(error)} Your draft is kept; choose Edit to change it.`;
      }
      if (deferred && state.context) {
        const refreshed = state.context.items.find((candidate) => candidate.item_id === item.item_id) ?? null;
        this.reconcileItemForm(state, item.item_id, form, refreshed, !this.isRecoveryUncertain());
      }
      this.notify(noteId);
      return;
    }

    if (!this.host.isLifecycleActive()) return;
    state.submittingItemId = null;
    form.pendingIdentity = null;
    state.forms.delete(item.item_id);
    await this.loadNote(noteId, {
      recorded: true,
      force: true,
      focusItemId: item.item_id,
    });
  }

  clear(): void {
    for (const state of this.notes.values()) {
      state.loadGeneration += 1;
      state.forms.clear();
    }
    this.notes.clear();
    this.subscribers.clear();
  }
}
