import { useEffect, useRef, useState } from 'react';

type Listener = (snapshot: GlobalLoadingSnapshot) => void;

export interface GlobalLoadingSnapshot {
  active: number;
  completed: number;
  total: number;
}

const SAFETY_RELEASE_MS = 20_000;

let activeCount = 0;
let batchCompleted = 0;
let batchTotal = 0;
const listeners = new Set<Listener>();

function getSnapshot(): GlobalLoadingSnapshot {
  return {
    active: activeCount,
    completed: batchCompleted,
    total: batchTotal,
  };
}

function notify() {
  const snap = getSnapshot();
  for (const fn of listeners) {
    try {
      fn(snap);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function beginGlobalLoading(): () => void {
  if (activeCount === 0) {
    batchCompleted = 0;
    batchTotal = 0;
  }
  activeCount += 1;
  batchTotal += 1;
  notify();

  let ended = false;
  let safetyTimer: ReturnType<typeof setTimeout> | null = null;

  const finish = () => {
    if (ended) return;
    ended = true;
    if (safetyTimer !== null) {
      clearTimeout(safetyTimer);
      safetyTimer = null;
    }
    activeCount = Math.max(0, activeCount - 1);
    batchCompleted = Math.min(batchTotal, batchCompleted + 1);
    notify();
  };

  if (typeof setTimeout === 'function') {
    safetyTimer = setTimeout(finish, SAFETY_RELEASE_MS);
  }

  return finish;
}

export function getGlobalLoadingCount(): number {
  return activeCount;
}

export async function trackGlobalLoading<T>(promise: Promise<T>): Promise<T> {
  const done = beginGlobalLoading();
  try {
    return await promise;
  } finally {
    done();
  }
}

export interface GlobalLoadingProgressState {
  visible: boolean;
  progress: number;
  active: boolean;
}

export function useGlobalLoadingProgress(forcedActive = false): GlobalLoadingProgressState {
  const [snap, setSnap] = useState<GlobalLoadingSnapshot>(() => getSnapshot());
  const [visible, setVisible] = useState<boolean>(() => forcedActive);
  const [progress, setProgress] = useState<number>(() => (forcedActive ? 24 : 0));
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  useEffect(() => {
    setSnap(getSnapshot());
    listeners.add(setSnap);
    return () => {
      listeners.delete(setSnap);
    };
  }, []);

  const isBusy = forcedActive || snap.active > 0;
  const ratioFloor =
    snap.total > 0 ? Math.min(86, Math.round(18 + (snap.completed / snap.total) * 68)) : 18;

  useEffect(() => {
    if (isBusy) {
      if (visibleRef.current) {
        setProgress((prev) => Math.max(prev, ratioFloor));
        return;
      }
      const delayMs = forcedActive ? 0 : 180;
      const showTimer = window.setTimeout(() => {
        if (forcedActive || activeCount > 0) {
          setVisible(true);
          setProgress((prev) => Math.max(prev, ratioFloor, 18));
        }
      }, delayMs);
      return () => window.clearTimeout(showTimer);
    }

    if (!visibleRef.current) {
      setProgress(0);
      return;
    }

    setProgress(100);
    const hideTimer = window.setTimeout(() => {
      setVisible(false);
    }, 240);
    const resetTimer = window.setTimeout(() => {
      if (activeCount === 0) {
        setProgress(0);
      }
    }, 460);
    return () => {
      window.clearTimeout(hideTimer);
      window.clearTimeout(resetTimer);
    };
  }, [isBusy, forcedActive, ratioFloor]);

  useEffect(() => {
    if (!isBusy || !visible) return;
    const tick = window.setInterval(() => {
      setProgress((prev) => {
        const floor = Math.max(prev, ratioFloor);
        if (floor >= 90) return floor;
        const step = Math.max(1.2, (90 - floor) * 0.14);
        return Math.min(90, Number((floor + step).toFixed(1)));
      });
    }, 220);
    return () => window.clearInterval(tick);
  }, [isBusy, visible, ratioFloor]);

  return {
    visible,
    progress,
    active: isBusy,
  };
}

export function useGlobalLoadingWhile(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    return beginGlobalLoading();
  }, [active]);
}

export function useGlobalLoading(): boolean {
  return useGlobalLoadingProgress(false).visible;
}
