import React from 'react';

export interface VoiceEqualizerProps {
  /** Normalized 0..1 amplitude values per frequency band. */
  bands: number[];
  /** Visual variant: compact inline bar for prompt composer, or larger wave for Live Voice overlay. */
  variant?: 'inline' | 'overlay';
  /** Mode color/animation hint. */
  mode?: 'recording' | 'speaking' | 'idle';
  /** Optional className for outer wrapper. */
  className?: string;
  /** Optional test id. */
  testId?: string;
}

const DEFAULT_IDLE_BANDS = [0.18, 0.28, 0.42, 0.56, 0.72, 0.84, 0.84, 0.72, 0.56, 0.42, 0.28, 0.18];

/**
 * Live audio equalizer visualizer driven by real WebAudio AnalyserNode spectrum bands.
 * Respects reduced-motion and stays strictly bounded inside its container contour.
 */
export const VoiceEqualizer: React.FC<VoiceEqualizerProps> = ({
  bands,
  variant = 'inline',
  mode = 'recording',
  className = '',
  testId = 'voice-equalizer',
}) => {
  const safeBands = bands.length > 0 ? bands : DEFAULT_IDLE_BANDS;
  const maxHeightPx = variant === 'overlay' ? 38 : 22;
  const minHeightPx = variant === 'overlay' ? 6 : 4;

  return (
    <div
      data-testid={testId}
      role="status"
      aria-live="off"
      aria-label={mode === 'speaking' ? 'Audio playback equalizer' : 'Voice recording equalizer'}
      className={`imp-voice-eq imp-voice-eq--${variant} imp-voice-eq--${mode} ${className}`.trim()}
    >
      {safeBands.map((raw, idx) => {
        const clamped = Number.isFinite(raw) ? Math.max(0.08, Math.min(1, raw)) : 0.12;
        const heightPx = Math.round(minHeightPx + clamped * (maxHeightPx - minHeightPx));
        return (
          <span
            key={idx}
            className="imp-voice-eq-bar"
            style={{
              height: `${heightPx}px`,
              opacity: mode === 'idle' ? 0.45 : Math.min(1, 0.52 + clamped * 0.48),
            }}
          />
        );
      })}
    </div>
  );
};
