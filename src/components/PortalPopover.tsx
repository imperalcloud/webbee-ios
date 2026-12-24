import React, { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useExclusivePopover } from '@imperal/ui-kit/workspace';

export interface PortalPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
  widthClass?: string;
  label: string;
  testId?: string;
  children: React.ReactNode;
}

/**
 * Viewport-clamped floating popover synced with the global `useExclusivePopover` bus
 * from `@imperal/ui-kit/workspace` (1:1 parity with Webbee Desktop).
 */
export const PortalPopover: React.FC<PortalPopoverProps> = ({
  open,
  onOpenChange,
  anchorRef,
  side = 'top',
  align = 'end',
  widthClass = 'w-64',
  label,
  testId,
  children,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number; ready: boolean }>({
    top: 0,
    left: 0,
    ready: false,
  });

  const handleClose = useCallback(() => {
    onOpenChange(false);
  }, [onOpenChange]);

  useExclusivePopover(testId || label, open, handleClose, [anchorRef, panelRef], { outside: false });

  const reposition = useCallback(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel) return;
    const aRect = anchor.getBoundingClientRect();
    const pRect = panel.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 10;
    const gap = 8;

    let top = side === 'top' ? aRect.top - pRect.height - gap : aRect.bottom + gap;
    if (top < pad) top = Math.min(vh - pRect.height - pad, aRect.bottom + gap);
    if (top + pRect.height > vh - pad) top = Math.max(pad, vh - pRect.height - pad);

    let left = align === 'end' ? aRect.right - pRect.width : aRect.left;
    if (left < pad) left = pad;
    if (left + pRect.width > vw - pad) left = Math.max(pad, vw - pRect.width - pad);

    setCoords({ top, left, ready: true });
  }, [anchorRef, side, align]);

  useLayoutEffect(() => {
    if (!open) {
      setCoords((c) => (c.ready ? { ...c, ready: false } : c));
      return;
    }
    reposition();
  }, [open, reposition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      onOpenChange(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpenChange(false);
    };
    const onResizeOrScroll = () => reposition();

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
    };
  }, [open, onOpenChange, anchorRef, reposition]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={label}
      data-testid={testId}
      data-no-thread-drag="true"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={{
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        visibility: coords.ready ? 'visible' : 'hidden',
      }}
      className={`imp-portal-popover ${widthClass} overflow-y-auto p-1.5 text-xs`}
    >
      {children}
    </div>,
    document.body
  );
};
