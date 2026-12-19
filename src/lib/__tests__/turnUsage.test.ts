import { describe, expect, it } from 'vitest';
import { chargedLineOf, compactCount } from '../turnUsage';

describe('chargedLineOf -- the charged turn under an answer, one form on every surface', () => {
  const charged = {
    charged: true, fresh_in: 3100, cache_read: 12000, cache_write: 0, out: 100, credits: 71, service_credits: 9,
  };

  it('reads the split from the message metadata', () => {
    expect(chargedLineOf({ metadata: charged })).toBe('in 3.1k · cache 12k · write 0 · out 100 · 71 cr · service 9 cr');
  });

  it('reads it from the message itself too, and speaks Russian', () => {
    expect(chargedLineOf({ ...charged }, true)).toBe('вход 3.1k · кэш 12k · запись 0 · выход 100 · 71 кр · служебные 9 кр');
  });

  it('shows nothing before the turn is charged -- never a guessed figure', () => {
    expect(chargedLineOf({ metadata: { fresh_in: 10, credits: 5 } })).toBeNull();
    expect(chargedLineOf(null)).toBeNull();
  });

  it('marks an approximate total and leaves out a zero service part', () => {
    expect(chargedLineOf({ metadata: { ...charged, service_credits: 0, approx: true } })).toBe(
      'in 3.1k · cache 12k · write 0 · out 100 · 71 cr ≈');
    expect(compactCount(2_400_000)).toBe('2.4M');
  });
});
