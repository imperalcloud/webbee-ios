import { api } from '../../lib/api';
import type { DeviceAsker } from '@imperal/ui-kit/work';

/** who asks to sign in with this device code: the gateway's own record (silent: an unknown code is a normal answer) */
export function lookupDeviceCode(normalizedCode: string): Promise<DeviceAsker> {
  return api.gateway<DeviceAsker>(`/v1/auth/cli/device/${encodeURIComponent(normalizedCode)}`, {
    method: 'GET',
    silent: true,
  });
}
