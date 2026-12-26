import type { GatewayClient } from '../gateway-client';
import { errorMessage } from '../projection/readers';
import { UI_GESTURE_CAPABILITIES } from '../contracts/gateway-v2';

/** The mark needs a Core that can keep it. Without one, no screen offers it. */
export const UNDERSTOOD_OFFERED = UI_GESTURE_CAPABILITIES.includes('understood.set');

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
  /** What to run once a target's mark has arrived; a key means it is on its way. */
  private readonly waiting = new Map<string, (() => void)[]>();
  /** Counts his clicks: an answer asked for before one of them is out of date. */
  private clicks = 0;

  constructor(private readonly host: UnderstoodHost) {}

  /** The loaded mark date, null when open, or undefined while not loaded yet. */
  mark(target: string): string | null | undefined {
    return this.dates.get(target);
  }

  /**
   * Ask Core for a mark once and run `arrived` when it is here.
   *
   * It never redraws the screen: that would take the focus away from where he
   * is, on every topic he opens.
   */
  ensureLoaded(target: string, arrived: () => void): void {
    if (this.dates.has(target)) return;
    const waiting = this.waiting.get(target);
    if (waiting) {
      waiting.push(arrived);
      return;
    }
    this.waiting.set(target, [arrived]);
    const asked = this.clicks;
    void this.host.gateway.inspectUnderstood(target)
      .catch(() => null)
      .then((date) => {
        const ready = this.waiting.get(target) ?? [];
        this.waiting.delete(target);
        if (asked !== this.clicks) {
          for (const again of ready) this.ensureLoaded(target, again);
          return;
        }
        this.dates.set(target, date);
        for (const show of ready) show();
      });
  }

  async toggle(target: string, understood: boolean): Promise<void> {
    try {
      const result = await this.host.mutate(
        () => this.host.gateway.setUnderstood(target, understood),
        { reload: false },
      );
      this.clicks += 1;
      this.dates.clear();
      this.dates.set(target, result.understood_on);
      this.host.redraw();
    } catch (error: unknown) {
      this.host.notify(errorMessage(error));
    }
  }
}
