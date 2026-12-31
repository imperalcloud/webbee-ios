// Native iOS Runtime Bridge (Low Power Mode, AVAudioSession resilience, NWPathMonitor Wi-Fi <-> 5G)
// Bridges Rust/Swift events (`webbee-ios-runtime-event`) and `ios_get_runtime_status` to the UI & Live Voice.

import { invokeCommand, isTauriEnvironment, listenEvent, type UnlistenFn } from './bridge';

export type EffectsPreference = 'auto' | 'on' | 'off';

export interface IosRuntimeStatus {
  supported: boolean;
  low_power_mode: boolean;
  network_satisfied: boolean;
  network_interface: 'wifi' | 'cellular' | 'wired' | 'other' | 'none' | 'unknown' | string;
  network_expensive?: boolean;
  network_constrained?: boolean;
  ts?: number;
}

export type IosRuntimeEvent =
  | {
      kind: 'runtime_snapshot';
      low_power_mode?: boolean;
      network_satisfied?: boolean;
      network_interface?: string;
      network_expensive?: boolean;
      network_constrained?: boolean;
      ts?: number;
    }
  | {
      kind: 'power_state' | 'low_power_mode';
      low_power_mode: boolean;
      ts?: number;
    }
  | {
      kind: 'audio_interruption';
      phase: 'began' | 'ended';
      should_resume?: boolean;
      ts?: number;
    }
  | {
      kind: 'audio_route_change';
      reason: 'old_device_unavailable' | 'new_device_available' | 'category_change' | 'override' | 'other' | string;
      ts?: number;
    }
  | {
      kind: 'network_path_change';
      network_satisfied: boolean;
      network_interface: string;
      previous_interface?: string;
      switched_interface?: boolean;
      network_expensive?: boolean;
      network_constrained?: boolean;
      ts?: number;
    };

export const IOS_RUNTIME_EVENT_NAME = 'webbee-ios-runtime-event';

export const DEFAULT_IOS_RUNTIME_STATUS: IosRuntimeStatus = {
  supported: false,
  low_power_mode: false,
  network_satisfied: true,
  network_interface: 'unknown',
};

/**
 * Resolves the effective `@imperal/ui-kit` effects prop (`'auto' | 'on' | 'off'`)
 * combining user preference with native iOS Low Power Mode.
 * - `'off'` always forces effects off (`data-effects="off"`).
 * - `'on'` keeps effects enabled regardless of power state.
 * - `'auto'` (default) disables effects immediately when iOS Low Power Mode is active,
 *   otherwise delegates to `@imperal/ui-kit` `'auto'` (which respects `prefers-reduced-motion`).
 */
export function resolveEffectiveEffectsMode(
  preference: EffectsPreference | string | undefined,
  lowPowerMode: boolean
): 'auto' | 'on' | 'off' {
  if (preference === 'off') return 'off';
  if (preference === 'on') return 'on';
  return lowPowerMode ? 'off' : 'auto';
}

/**
 * Synchronizes `data-effects` and `data-reduce-effects` on `document.documentElement`
 * so CSS selectors in `mobile.css` and `@imperal/ui-kit` react immediately with zero flicker.
 */
export function syncDocumentEffectsAttributes(
  effectiveMode: 'auto' | 'on' | 'off',
  lowPowerMode: boolean,
  target: HTMLElement | null = typeof document !== 'undefined' ? document.documentElement : null
): void {
  if (!target) return;
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const shouldDisable =
    effectiveMode === 'off' || (effectiveMode === 'auto' && (lowPowerMode || reducedMotion));

  if (shouldDisable) {
    target.setAttribute('data-effects', 'off');
    target.setAttribute('data-reduce-effects', 'true');
  } else {
    target.setAttribute('data-effects', 'on');
    target.removeAttribute('data-reduce-effects');
  }

  if (lowPowerMode) {
    target.setAttribute('data-low-power', 'true');
  } else {
    target.removeAttribute('data-low-power');
  }
}

export async function fetchIosRuntimeStatus(): Promise<IosRuntimeStatus> {
  if (!isTauriEnvironment()) return { ...DEFAULT_IOS_RUNTIME_STATUS };
  try {
    const raw = await invokeCommand<Partial<IosRuntimeStatus>>('ios_get_runtime_status');
    return {
      supported: Boolean(raw?.supported),
      low_power_mode: Boolean(raw?.low_power_mode),
      network_satisfied: raw?.network_satisfied !== false,
      network_interface: typeof raw?.network_interface === 'string' ? raw.network_interface : 'unknown',
      network_expensive: Boolean(raw?.network_expensive),
      network_constrained: Boolean(raw?.network_constrained),
      ts: typeof raw?.ts === 'number' ? raw.ts : undefined,
    };
  } catch {
    return { ...DEFAULT_IOS_RUNTIME_STATUS };
  }
}

export function listenIosRuntimeEvents(
  handler: (event: IosRuntimeEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriEnvironment()) {
    return Promise.resolve(() => {});
  }
  return listenEvent<IosRuntimeEvent>(IOS_RUNTIME_EVENT_NAME, (payload) => {
    if (payload && typeof payload === 'object' && typeof payload.kind === 'string') {
      handler(payload);
    }
  });
}
