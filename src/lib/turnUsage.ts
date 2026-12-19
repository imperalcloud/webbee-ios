/**
 * The turn's usage as it was charged, under an answer -- one form on every surface (panel, desktop, terminal, phone):
 * "in 3.1k · cache 12k · write 0 · out 100 · 71 cr · service 9 cr". Present once the charge is recorded on the
 * message (charged: true with its split); absent before that, never guessed.
 */
type Bag = Record<string, unknown>;

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** 3100 -> "3.1k", 12000 -> "12k", 2400000 -> "2.4M". */
export function compactCount(n: number): string {
  const one = (x: number) => x.toFixed(1).replace(/\.0$/, '');
  if (n >= 1_000_000) return `${one(n / 1_000_000)}M`;
  if (n >= 1_000) return `${one(n / 1_000)}k`;
  return String(n);
}

/** The charged line of a message (its own fields or its metadata), or null when the turn is not charged yet. */
export function chargedLineOf(msg: { metadata?: unknown } & Bag | null | undefined, isRu = false): string | null {
  if (!msg) return null;
  const meta = msg.metadata && typeof msg.metadata === 'object' ? (msg.metadata as Bag) : {};
  const pick = (k: string) => (k in msg ? msg[k] : meta[k]);
  if (!pick('charged')) return null;
  const cr = isRu ? 'кр' : 'cr';
  const parts = [
    `${isRu ? 'вход' : 'in'} ${compactCount(num(pick('fresh_in')))}`,
    `${isRu ? 'кэш' : 'cache'} ${compactCount(num(pick('cache_read')))}`,
    `${isRu ? 'запись' : 'write'} ${compactCount(num(pick('cache_write')))}`,
    `${isRu ? 'выход' : 'out'} ${compactCount(num(pick('out')))}`,
    `${num(pick('credits')).toLocaleString('en-US')} ${cr}${pick('approx') ? ' ≈' : ''}`,
  ];
  const service = num(pick('service_credits'));
  if (service > 0) parts.push(`${isRu ? 'служебные' : 'service'} ${service.toLocaleString('en-US')} ${cr}`);
  return parts.join(' · ');
}
