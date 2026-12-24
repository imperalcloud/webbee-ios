import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { IconButton } from '@imperal/ui-kit/controls';
import { tx } from '../../lib/i18n';

export interface MobileSheetProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  /** Optional header action rendered to the left of the close button. */
  headerAction?: React.ReactNode;
  /** 'tall' uses up to 82dvh (expandable to full height), 'auto' hugs content (also expandable). */
  height?: 'tall' | 'auto';
  testId?: string;
  children: React.ReactNode;
}

export type SheetSnapResult = 'close' | 'default' | 'expanded';

/**
 * Pure detent resolver for mobile bottom-sheet drag gestures.
 * Positive `deltaY` = pulled down, negative `deltaY` = pulled up.
 * `velocityY` is px/ms (positive = downward flick, negative = upward flick).
 */
export function resolveMobileSheetSnap(params: {
  deltaY: number;
  velocityY: number;
  wasExpanded: boolean;
  panelHeight: number;
}): SheetSnapResult {
  const { deltaY, velocityY, wasExpanded, panelHeight } = params;
  const closeThreshold = Math.min(130, Math.max(76, panelHeight * 0.24));
  const expandThreshold = 46;

  // Fast downward flick always dismisses immediately (or collapses from expanded if very short drag)
  if (velocityY > 0.55 && deltaY > 28) {
    return 'close';
  }
  // Fast upward flick expands to full screen
  if (velocityY < -0.4 && deltaY < -24) {
    return 'expanded';
  }

  if (wasExpanded) {
    if (deltaY >= closeThreshold * 1.45) return 'close';
    if (deltaY >= 64) return 'default';
    return 'expanded';
  }

  if (deltaY >= closeThreshold) return 'close';
  if (deltaY <= -expandThreshold) return 'expanded';
  return 'default';
}

/**
 * Minimalist iOS/Android bottom sheet using canonical Imperal tokens.
 * Supports smooth 1:1 touch/pointer drag on the grabber pill & header:
 * - Pull up to expand to full height
 * - Pull down to collapse or dismiss
 * - Backdrop tap, Escape key & 44px close button also dismiss
 */
export const MobileSheet: React.FC<MobileSheetProps> = ({
  open,
  title,
  subtitle,
  onClose,
  headerAction,
  height = 'tall',
  testId,
  children,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dragOffsetY, setDragOffsetY] = useState(0);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const dragStartYRef = useRef<number | null>(null);
  const dragStartTimeRef = useRef<number>(0);
  const lastYRef = useRef<number>(0);
  const lastTimeRef = useRef<number>(0);
  const velocityRef = useRef<number>(0);
  const dragOffsetRef = useRef<number>(0);
  const expandedRef = useRef<boolean>(false);
  const didMoveRef = useRef<boolean>(false);
  const activeTouchIdRef = useRef<number | null>(null);
  const activePointerIdRef = useRef<number | null>(null);

  expandedRef.current = expanded;

  useEffect(() => {
    if (!open) {
      setExpanded(false);
      setDragging(false);
      setDragOffsetY(0);
      dragOffsetRef.current = 0;
      dragStartYRef.current = null;
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const beginDrag = useCallback((clientY: number) => {
    const now = performance.now();
    dragStartYRef.current = clientY;
    dragStartTimeRef.current = now;
    lastYRef.current = clientY;
    lastTimeRef.current = now;
    velocityRef.current = 0;
    dragOffsetRef.current = 0;
    didMoveRef.current = false;
    setDragging(true);
    setDragOffsetY(0);
  }, []);

  const moveDrag = useCallback((clientY: number) => {
    if (dragStartYRef.current === null) return;
    const now = performance.now();
    const rawDelta = clientY - dragStartYRef.current;
    if (Math.abs(rawDelta) > 4) {
      didMoveRef.current = true;
    }
    const dt = Math.max(1, now - lastTimeRef.current);
    velocityRef.current = (clientY - lastYRef.current) / dt;
    lastYRef.current = clientY;
    lastTimeRef.current = now;

    // Smooth 1:1 downward drag; gentle rubber-band resistance when pulling upward
    let visualOffset = rawDelta;
    if (rawDelta < 0) {
      visualOffset = expandedRef.current
        ? Math.max(-24, rawDelta * 0.18)
        : Math.max(-140, rawDelta * 0.55);
    }
    dragOffsetRef.current = rawDelta;
    setDragOffsetY(visualOffset);
  }, []);

  const endDrag = useCallback(() => {
    if (dragStartYRef.current === null) return;
    const rawDelta = dragOffsetRef.current;
    const velocityY = velocityRef.current;
    const panelHeight = panelRef.current?.getBoundingClientRect().height || 420;

    dragStartYRef.current = null;
    activeTouchIdRef.current = null;
    activePointerIdRef.current = null;
    setDragging(false);
    setDragOffsetY(0);
    dragOffsetRef.current = 0;

    if (!didMoveRef.current) return;

    const snap = resolveMobileSheetSnap({
      deltaY: rawDelta,
      velocityY,
      wasExpanded: expandedRef.current,
      panelHeight,
    });

    if (snap === 'close') {
      onClose();
    } else if (snap === 'expanded') {
      setExpanded(true);
    } else {
      setExpanded(false);
    }
  }, [onClose]);

  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement | null)?.closest('button, a, input, textarea, select')) {
        return;
      }
      const touch = e.touches[0];
      if (!touch) return;
      activeTouchIdRef.current = touch.identifier;
      beginDrag(touch.clientY);
    },
    [beginDrag]
  );

  const handleTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (dragStartYRef.current === null) return;
      const touch = Array.from(e.touches).find((t) => t.identifier === activeTouchIdRef.current) ?? e.touches[0];
      if (!touch) return;
      moveDrag(touch.clientY);
    },
    [moveDrag]
  );

  const handleTouchEnd = useCallback(() => {
    endDrag();
  }, [endDrag]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      // Touch is handled by dedicated touch handlers for reliable iOS WKWebView tracking
      if (e.pointerType === 'touch') return;
      if ((e.target as HTMLElement | null)?.closest('button, a, input, textarea, select')) {
        return;
      }
      activePointerIdRef.current = e.pointerId;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore if unsupported
      }
      beginDrag(e.clientY);
    },
    [beginDrag]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'touch') return;
      if (activePointerIdRef.current !== e.pointerId) return;
      moveDrag(e.clientY);
    },
    [moveDrag]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'touch') return;
      if (activePointerIdRef.current !== e.pointerId) return;
      endDrag();
    },
    [endDrag]
  );

  if (!open) return null;

  const panelClasses = [
    'imp-mobile-sheet-panel',
    expanded
      ? 'imp-mobile-sheet-panel--expanded'
      : height === 'tall'
      ? 'imp-mobile-sheet-panel--tall'
      : 'imp-mobile-sheet-panel--auto',
    dragging ? 'imp-mobile-sheet-panel--dragging' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const backdropMixPct = dragging && dragOffsetY > 0
    ? Math.max(24, Math.round(100 * (1 - dragOffsetY / 380)))
    : undefined;

  const panelStyle: React.CSSProperties | undefined = dragging
    ? {
        transform: `translate3d(0, ${dragOffsetY.toFixed(1)}px, 0)`,
        transition: 'none',
      }
    : undefined;

  const sheetMarkup = (
    <div
      className="imp-mobile-sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid={testId}
      data-sheet-state={expanded ? 'expanded' : 'default'}
      style={
        backdropMixPct !== undefined
          ? { background: `color-mix(in srgb, var(--imp-sheet-backdrop) ${backdropMixPct}%, transparent)` }
          : undefined
      }
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={panelRef} className={panelClasses} style={panelStyle}>
        <div
          className="imp-mobile-sheet-drag-zone"
          data-testid={testId ? `${testId}-drag-zone` : 'mobile-sheet-drag-zone'}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchEnd}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        >
          <div
            className="imp-mobile-sheet-handle-row"
            data-testid={testId ? `${testId}-handle` : 'mobile-sheet-handle'}
            onClick={() => {
              if (!didMoveRef.current) {
                setExpanded((prev) => !prev);
              }
            }}
          >
            <div className="imp-mobile-sheet-handle" />
          </div>

          <div className="imp-mobile-sheet-header">
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-[15px] font-semibold text-body">
                {title}
              </h2>
              {subtitle && (
                <p className="truncate text-xs text-muted">
                  {subtitle}
                </p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {headerAction}
              <IconButton
                size="lg"
                onClick={onClose}
                label={tx('apps.close')}
                data-testid={testId ? `${testId}-close` : 'mobile-sheet-close'}
                icon={<X className="h-4 w-4" />}
              />
            </div>
          </div>
        </div>

        <div className="imp-mobile-sheet-body">{children}</div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(sheetMarkup, document.body) : sheetMarkup;
};
