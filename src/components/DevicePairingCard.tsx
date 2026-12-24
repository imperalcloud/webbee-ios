import React, { useState } from 'react';
import { Copy, ExternalLink, RefreshCw } from 'lucide-react';
import { Button } from '@imperal/ui-kit/controls';
import { tx } from '../lib/i18n';
import { isImperalHttpsUrl } from '../lib/imperalConfig';
import { openExternalUrl } from '../lib/bridge';

export { isImperalHttpsUrl };

/**
 * Canonical device-pairing card for signing in from an already signed-in device
 * (Desktop, Panel, or another mobile device) using the shared `/v1/auth/cli/device/*` flow.
 */
export const DevicePairingCard: React.FC<{
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
}> = ({ userCode, verificationUri, verificationUriComplete }) => {
  const raw = verificationUriComplete || verificationUri;
  const link = isImperalHttpsUrl(raw) ? raw : '';
  const [copied, setCopied] = useState(false);

  return (
    <div className="flex flex-col items-center gap-3 text-center" data-testid="device-pairing-card">
      {!link && (
        <div role="alert" className="w-full notice notice-danger p-2 text-xs text-danger">
          {tx('devicePairingCard.the_sign_in_address_is')}
        </div>
      )}

      <div className="flex flex-col items-center gap-1.5">
        <span className="text-2xs uppercase tracking-wider text-muted">
          {tx('devicePairingCard.confirmation_code')}
        </span>
        <Button
          size="lg"
          onClick={() => {
            void navigator.clipboard?.writeText(userCode).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
          title={tx('devicePairingCard.copy_the_code')}
          className="font-mono text-xl font-bold tracking-widest"
          trailing={<Copy className="h-3.5 w-3.5 text-muted" />}
        >
          {userCode}
        </Button>
        {copied && <span className="text-2xs text-success">{tx('devicePairingCard.copied')}</span>}
      </div>

      <p className="text-xs leading-relaxed text-muted">{tx('devicePairingCard.hint')}</p>

      {link && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => void openExternalUrl(link)}
          trailing={<ExternalLink className="h-3.5 w-3.5" />}
        >
          {verificationUri.replace(/^https?:\/\//, '')}
        </Button>
      )}

      <div className="flex items-center justify-center gap-2 text-xs text-muted">
        <RefreshCw className="h-3.5 w-3.5 animate-spin text-primary" />
        <span>{tx('devicePairingCard.waiting_for_approval')}</span>
      </div>
    </div>
  );
};
