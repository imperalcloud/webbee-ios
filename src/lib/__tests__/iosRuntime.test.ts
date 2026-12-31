import { describe, expect, it } from 'vitest';
import {
  DEFAULT_IOS_RUNTIME_STATUS,
  fetchIosRuntimeStatus,
  resolveEffectiveEffectsMode,
  syncDocumentEffectsAttributes,
} from '../iosRuntime';

describe('iosRuntime — Low Power Mode & effects synchronization', () => {
  it('resolves effective effects mode with iOS Low Power Mode override only in auto mode', () => {
    expect(resolveEffectiveEffectsMode('auto', false)).toBe('auto');
    expect(resolveEffectiveEffectsMode(undefined, false)).toBe('auto');
    expect(resolveEffectiveEffectsMode('auto', true)).toBe('off');
    expect(resolveEffectiveEffectsMode('on', true)).toBe('on');
    expect(resolveEffectiveEffectsMode('on', false)).toBe('on');
    expect(resolveEffectiveEffectsMode('off', false)).toBe('off');
    expect(resolveEffectiveEffectsMode('off', true)).toBe('off');
  });

  it('syncs data-effects, data-reduce-effects and data-low-power attributes on target element', () => {
    const attrs = new Map<string, string>();
    const fakeEl = {
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      removeAttribute: (k: string) => attrs.delete(k),
    } as unknown as HTMLElement;

    syncDocumentEffectsAttributes('off', true, fakeEl);
    expect(attrs.get('data-effects')).toBe('off');
    expect(attrs.get('data-reduce-effects')).toBe('true');
    expect(attrs.get('data-low-power')).toBe('true');

    syncDocumentEffectsAttributes('on', false, fakeEl);
    expect(attrs.get('data-effects')).toBe('on');
    expect(attrs.has('data-reduce-effects')).toBe(false);
    expect(attrs.has('data-low-power')).toBe(false);
  });

  it('returns safe default runtime status outside Tauri runtime', async () => {
    const status = await fetchIosRuntimeStatus();
    expect(status).toEqual(DEFAULT_IOS_RUNTIME_STATUS);
    expect(status.supported).toBe(false);
    expect(status.low_power_mode).toBe(false);
    expect(status.network_satisfied).toBe(true);
  });
});
