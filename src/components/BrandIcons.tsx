import React from 'react';

interface ImperalLogoProps {
  className?: string;
  size?: number;
  title?: string;
}

/**
 * Official Imperal geometric mark (exact paths from imperal.io/public/imperal-logo.svg).
 * Uses currentColor so it adapts cleanly across dark/light themes and primary buttons.
 */
export const ImperalLogo: React.FC<ImperalLogoProps> = ({
  className = 'h-5 w-5',
  size,
  title = 'Imperal',
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 1080 1080"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    role="img"
    aria-label={title}
  >
    <path
      d="M961.706 725.449L862.646 786.756L818.667 720.129L818.938 719.972L542.242 304.402L264.648 721.318L541.303 881.902L678.628 801.807L724.947 871.978L539.257 986.9L118.297 727.498L540.684 93.1191L961.706 725.449Z"
      fill="currentColor"
    />
    <path
      d="M581.993 285.635L709.495 477.129L737.754 519.572L693.708 545.263L565.774 619.88L541.625 633.965L517.446 619.931L389.963 545.934L345.77 520.282L374.089 477.75L502.004 285.635L541.999 225.568L581.993 285.635Z"
      fill="transparent"
      stroke="currentColor"
      strokeWidth="96.096"
    />
  </svg>
);

interface WebbeeLogoProps {
  className?: string;
  alt?: string;
}

/**
 * Official Webbee Desktop app icon (from public/icons/webbee.png).
 */
export const WebbeeLogo: React.FC<WebbeeLogoProps> = ({
  className = 'h-4 w-4 rounded-md',
  alt = 'Webbee',
}) => (
  <img
    src="/icons/webbee.png"
    alt={alt}
    className={`object-cover shrink-0 select-none ${className}`}
    draggable={false}
  />
);
