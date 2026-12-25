import type { GatewayClient } from '../gateway-client';
import { errorMessage } from '../projection/readers';

const LONG_MONTHS: readonly string[] = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** Turn an ISO calendar day into the words the button shows: "23 December 2026". */
export function formatUnderstoodDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(day)) return iso;
  return `${day} ${LONG_MONTHS[month - 1]} ${match[1]}`;
}

export interface UnderstoodHost {
  readonly gateway: Pick<GatewayClient, 'inspectUnderstood' | 'setUnderstood'>;
  mutate<T>(
    action: () => T | PromiseLike<T>,
    options?: { reload?: boolean },
  ): Promise<T>;
  redraw(): void;
  notify(message: string): void;
}

/**
 * Per-load cache of Aram's private "Understood" marks for the visible screen.
 *
 * Marks come from Core's answer to `inspect`, never from `generated/manifest.json`:
 * the published projection is public data and may not carry private marks. The
 * cache lives only for this plugin load and never reaches `data.json`.
 */
export class UnderstoodState {
  private readonly dates = new Map<string, string | null>();
  private readonly loading = new Set<string>();

  constructor(private readonly host: UnderstoodHost) {}

  /** The loaded mark date, null when open, or undefined while not loaded yet. */
  mark(target: string): string | null | undefined {
    return this.dates.get(target);
  }

  ensureLoaded(target: string): void {
    if (this.dates.has(target) || this.loading.has(target)) return;
    this.loading.add(target);
    void this.host.gateway.inspectUnderstood(target)
      .then((date) => { this.dates.set(target, date); })
      .catch(() => { this.dates.set(target, null); })
      .finally(() => {
        this.loading.delete(target);
        this.host.redraw();
      });
  }

  async toggle(target: string, understood: boolean): Promise<void> {
    try {
      const result = await this.host.mutate(
        () => this.host.gateway.setUnderstood(target, understood),
        { reload: false },
      );
      this.dates.clear();
      this.dates.set(target, result.understood_on);
      this.host.redraw();
    } catch (error: unknown) {
      this.host.notify(errorMessage(error));
    }
  }
}
