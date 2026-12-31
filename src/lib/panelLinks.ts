import { DEFAULT_PANEL_URL } from '@imperal/ui-kit/work';

/**
 * The panel's Security section, where a waiting device key can be approved when the current device
 * cannot sign the approval itself. The panel's settings page anchors it as #security.
 */
export function securitySettingsUrl(panelUrl?: string | null): string {
  const base = (panelUrl || DEFAULT_PANEL_URL).trim().replace(/\/+$/, '');
  return `${base}/settings#security`;
}

/**
 * The panel's Connections (Cloud SSH) page for managing saved servers.
 */
export function connectionsSettingsUrl(panelUrl?: string | null): string {
  const base = (panelUrl || DEFAULT_PANEL_URL).trim().replace(/\/+$/, '');
  return `${base}/connections`;
}
