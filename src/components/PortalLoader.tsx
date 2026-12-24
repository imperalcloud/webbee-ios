import React from 'react';
import { ImperalLogo } from '@imperal/ui-kit/shell';

/**
 * Canonical Lit Hive entrance loader: the Imperal mark inside a hexagonal ring
 * with a running blue -> honey beam and breathing glow (compositor only,
 * respects prefers-reduced-motion).
 */
export const PortalLoader: React.FC<{ size?: number }> = ({ size = 168 }) => {
  const r = size / 2;
  const pts = Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 3) * i;
    return `${(r + (r - 8) * Math.cos(a)).toFixed(2)},${(r + (r - 8) * Math.sin(a)).toFixed(2)}`;
  }).join(' ');
  return (
    <div
      className="portal-loader relative flex items-center justify-center"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <div className="portal-loader-glow absolute" />
      <svg className="absolute inset-0" width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <defs>
          <linearGradient id="portal-beam" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--imp-gray-50)" />
            <stop offset="45%" stopColor="var(--imp-blue-400)" />
            <stop offset="100%" stopColor="var(--imp-yellow-500)" />
          </linearGradient>
        </defs>
        <polygon className="portal-loader-ring" points={pts} fill="none" strokeWidth="1.2" />
        <polygon
          className="portal-loader-beam"
          points={pts}
          fill="none"
          stroke="url(#portal-beam)"
          strokeWidth="2.2"
          strokeLinecap="round"
          pathLength={100}
        />
        <polygon
          className="portal-loader-beam portal-loader-beam-2"
          points={pts}
          fill="none"
          stroke="url(#portal-beam)"
          strokeWidth="1.4"
          strokeLinecap="round"
          pathLength={100}
        />
      </svg>
      <ImperalLogo className="portal-loader-mark relative" title="Imperal" />
    </div>
  );
};

/** Three animated portal dots used in loading and pairing states. */
export const PortalDots: React.FC = () => (
  <span className="portal-dots inline-flex items-center gap-1" aria-hidden="true">
    <span />
    <span />
    <span />
  </span>
);
