/**
 * Device-signed release helper for iOS/Mobile.
 * Money and person-only decisions that require a trusted device signature are currently
 * released on macOS Desktop or the Web Panel until iOS biometric decision-signing commands
 * are wired end-to-end.
 */
import type { ConfirmationGate, DecisionRequestOptions } from '@imperal/ui-kit/work';

export { needsDeviceRelease } from '@imperal/ui-kit/work';

/** Whether this device can currently sign high-risk confirmation releases locally. */
export function canReleaseOnThisDevice(): boolean {
  return false;
}

export async function signDecision(_gate: ConfirmationGate, _decision: string): Promise<DecisionRequestOptions> {
  throw new Error('Device-signed decision release is not enabled on this iOS build yet; approve in the Web Panel or macOS Desktop.');
}
