import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Coins,
  ExternalLink,
  KeyRound,
  PanelLeft,
  RefreshCw,
  ShieldCheck,
  Wrench,
  X,
} from 'lucide-react';
import {
  DeclarativeRenderer,
  ViewSkeleton,
  type OnLoadDeferredFn,
  type UIAction,
  type UINode,
  type UploadFilesContext,
  type UploadedFileRef,
} from '@imperal/ui-kit';
import {
  ViewSpecRenderer,
  type CommandResult,
  type OnExecuteViewCommandFn,
  type OnFetchViewSourceFn,
  type OnViewFileOpenFn,
  type ViewAction,
  type ViewSpec,
} from '@imperal/ui-kit/view-spec';
import { MobileModularBillingSection } from './MobileModularBillingSection';
import { api, type ExtensionViewSpecFetchResult, type ExtensionViewSpecResponse } from '../../lib/api';
import { DEFAULT_PANEL_URL } from '../../lib/imperalConfig';
import { invokeCommand, isTauriRuntime, listenEvent, openExternalUrl } from '../../lib/bridge';
import {
  extractActionRedirectUrl,
  resolveExtensionPanels,
  resolveExtensionRuntimeMeta,
  type ExtensionRuntimeMeta,
  type ResolvedExtensionPanels,
} from '../../lib/extensionPanels';
import {
  extractBatchCallResponses,
  extractViewSpec,
  getCachedExtPanel,
  getCachedExtViewSpec,
  invalidateExtPanelCache,
  mergeDeclarativeActionParams,
  resolveSlotSkeletonHint,
  resolveViewSpecSlots,
  setCachedExtPanel,
  setCachedExtViewSpec,
  setExtPanelCacheOwner,
  touchCachedExtViewSpec,
  unwrapBatchEntryPayload,
  uploadDeclarativeFiles,
} from '../../lib/extPanelCache';
import { resolveSafeExternalActionUrl } from '../../lib/extUrlSafety';
import { beginGlobalLoading } from '../../lib/globalLoading';
import { buildExtensionFileTransferParams, normalizeFileRef } from '../../lib/files';
import { extractDeclarativeUiNode } from '@imperal/ui-kit/shell';
import { UiAlert, isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
import { useOptionalDesktopShell } from '@imperal/ui-kit/shell';
import { useGlobalLoadingWhile } from '../../lib/globalLoading';
import type { ExtensionApp } from '@imperal/ui-kit/work';
import { tx } from '../../lib/i18n';
import { Button, Chip, IconButton, SegmentedControl } from '@imperal/ui-kit/controls';

export interface ExtAppViewProps {
  appId: string;
  apps: ExtensionApp[];
  userId?: string;
  onBack: () => void;
  onSelectApp?: (appId: string) => void;
  onOpenCloudPanel: () => void;
}

type PanelSlotKey = 'left' | 'center' | 'right' | 'overlay';

interface LastPanelCall {
  fn: string;
  params: Record<string, unknown>;
}

function extractResponseError(res: Record<string, unknown> | null | undefined): string | null {
  if (!res || typeof res !== 'object') return null;
  if (res.status === 'error' || res.ok === false) {
    const err = res.error ?? res.detail ?? res.message;
    if (typeof err === 'string' && err.trim()) return err.trim();
  }
  return null;
}

function extractResponseMessage(res: Record<string, unknown> | null | undefined): string | null {
  if (!res || typeof res !== 'object') return null;
  const candidates = [
    res.message,
    res.summary,
    res.data && typeof res.data === 'object' ? (res.data as Record<string, unknown>).message : undefined,
    res.data && typeof res.data === 'object' ? (res.data as Record<string, unknown>).summary : undefined,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return null;
}

export const ExtAppView: React.FC<ExtAppViewProps> = ({
  appId,
  apps,
  userId,
  onBack,
  onOpenCloudPanel,
}) => {
  const { locale } = useI18n();
  const shell = useOptionalDesktopShell();

  const appMeta = apps.find((a) => a.app_id.toLowerCase() === appId.toLowerCase());
  const [runtimeMeta, setRuntimeMeta] = useState<ExtensionRuntimeMeta | null>(null);
  const [panels, setPanels] = useState<ResolvedExtensionPanels>(() =>
    resolveExtensionPanels(appId, appMeta?.ui)
  );

  const title =
    runtimeMeta?.name ||
    appMeta?.display_name ||
    appMeta?.title ||
    appMeta?.name ||
    (appId === 'billing' ? (tx('extAppView.billing')) : appId);

  const description =
    runtimeMeta?.description || appMeta?.short_description || appMeta?.description || '';

  const [leftUi, setLeftUi] = useState<UINode | null>(null);
  const [centerUi, setCenterUi] = useState<UINode | null>(null);
  const [rightUi, setRightUi] = useState<UINode | null>(null);
  const [leftViewSpec, setLeftViewSpec] = useState<ViewSpec | null>(null);
  const [centerViewSpec, setCenterViewSpec] = useState<ViewSpec | null>(null);
  const [rightViewSpec, setRightViewSpec] = useState<ViewSpec | null>(null);
  const [viewSignalValues, setViewSignalValues] = useState<Record<string, unknown>>({});
  const [rightOpen, setRightOpen] = useState(false);
  const [leftOpen, setLeftOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : false
  );

  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [rightLoading, setRightLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [billingSection, setBillingSection] = useState<'account' | 'invoices' | 'analytics'>('account');
  const [liveWallet, setLiveWallet] = useState<{
    balance?: number;
    plan?: string;
    status?: string;
  } | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    message: string;
    resolve: (ok: boolean) => void;
  } | null>(null);

  const panelsRef = useRef<ResolvedExtensionPanels>(panels);
  panelsRef.current = panels;

  const lastCenterCallRef = useRef<LastPanelCall>({
    fn: appId === 'billing' ? '__panel__dashboard' : '__panel__center',
    params: appId === 'billing' ? { section: 'account' } : {},
  });
  const lastLeftCallRef = useRef<LastPanelCall | null>(null);
  const loadSeqRef = useRef(0);

  const cacheOwnerId =
    userId?.trim() ||
    shell?.user?.imperal_id?.trim() ||
    shell?.user?.id?.trim() ||
    null;

  useEffect(() => {
    setExtPanelCacheOwner(cacheOwnerId);
  }, [cacheOwnerId]);

  const handleDeclarativeConfirm = useCallback((message: string): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      setPendingConfirm({
        message: message || (tx('extAppView.confirm_this_action')),
        resolve,
      });
    });
  }, [locale]);

  const settleConfirm = useCallback((accepted: boolean) => {
    setPendingConfirm((current) => {
      if (current) {
        current.resolve(accepted);
      }
      return null;
    });
  }, []);

  useEffect(() => {
    if (!pendingConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        settleConfirm(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingConfirm, settleConfirm]);

  const callExtensionRaw = useCallback(
    async (
      fnName: string,
      params: Record<string, unknown> = {},
      opts?: { signal?: AbortSignal; silent?: boolean }
    ) => {
      const endLoading = opts?.silent ? () => {} : beginGlobalLoading();
      try {
        return (isTauriRuntime()
          ? await invokeCommand<Record<string, unknown>>('call_extension_action', {
              app_id: appId,
              function: fnName,
              params,
            })
          : await api.callExtension(appId, fnName, params, userId, opts)) as Record<string, unknown>;
      } finally {
        endLoading();
      }
    },
    [appId, userId]
  );

  const callExtensionBatchRaw = useCallback(
    async (
      calls: Array<{ function: string; params: Record<string, unknown> }>,
      opts?: { silent?: boolean }
    ): Promise<Array<Record<string, unknown>> | null> => {
      if (calls.length === 0) return [];
      const endLoading = opts?.silent ? () => {} : beginGlobalLoading();
      try {
        const raw = isTauriRuntime()
          ? await invokeCommand<unknown>('call_extension_batch', {
              app_id: appId,
              calls,
            })
          : await api.callExtensionBatch(appId, calls, userId, { silent: true });
        return extractBatchCallResponses(raw, calls.length);
      } catch {
        return null;
      } finally {
        endLoading();
      }
    },
    [appId, userId]
  );

  const callExtensionBatchStreamRaw = useCallback(
    async (
      calls: Array<{ function: string; params: Record<string, unknown> }>,
      onSlotFrame: (index: number, payload: Record<string, unknown>) => void,
      opts?: { silent?: boolean }
    ): Promise<Set<number>> => {
      const delivered = new Set<number>();
      if (calls.length === 0) return delivered;
      const endLoading = opts?.silent ? () => {} : beginGlobalLoading();
      const handleFrame = (frame: unknown) => {
        if (!frame || typeof frame !== 'object') return;
        const rec = frame as Record<string, unknown>;
        const rawIdx =
          typeof rec.index === 'number' && Number.isInteger(rec.index)
            ? rec.index
            : typeof rec.i === 'number' && Number.isInteger(rec.i)
              ? rec.i
              : -1;
        let idx = rawIdx;
        if (idx < 0 && typeof rec.function === 'string') {
          idx = calls.findIndex((c, i) => !delivered.has(i) && c.function === rec.function);
        }
        if (idx < 0 || idx >= calls.length || delivered.has(idx)) return;
        delivered.add(idx);
        onSlotFrame(idx, unwrapBatchEntryPayload(rec));
      };

      let unlisten: (() => void) | null = null;
      try {
        if (isTauriRuntime()) {
          const streamId = `ext-${appId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          unlisten = await listenEvent<{
            stream_id?: string;
            app_id?: string;
            frame?: Record<string, unknown>;
          }>('ext_batch_stream_chunk', (evt) => {
            if (!evt || evt.stream_id !== streamId) return;
            handleFrame(evt.frame);
          });
          const res = await invokeCommand<{ frames?: unknown[] }>('call_extension_batch_stream', {
            app_id: appId,
            calls,
            stream_id: streamId,
          });
          if (Array.isArray(res?.frames)) {
            for (const f of res.frames) {
              handleFrame(f);
            }
          }
        } else {
          await api.callExtensionBatchStream(
            appId,
            calls,
            (frame) => handleFrame(frame),
            userId,
            { silent: opts?.silent }
          );
        }
      } catch {
        // Return whatever slots arrived before failure; caller falls back to /batch or /call for missing slots.
      } finally {
        unlisten?.();
        endLoading();
      }
      return delivered;
    },
    [appId, userId]
  );

  const fetchExtensionViewSpecRaw = useCallback(
    async (opts?: {
      slot?: string;
      ifNoneMatch?: string;
      silent?: boolean;
    }): Promise<ExtensionViewSpecFetchResult | null> => {
      const endLoading = opts?.silent ? () => {} : beginGlobalLoading();
      try {
        if (isTauriRuntime()) {
          const raw = await invokeCommand<Record<string, unknown>>('get_extension_view_spec', {
            app_id: appId,
            slot: opts?.slot ?? null,
            if_none_match: opts?.ifNoneMatch ?? null,
          });
          if (!raw || typeof raw !== 'object') return null;
          const etag = typeof raw.etag === 'string' ? raw.etag.trim() : '';
          if (raw.not_modified === true) {
            return {
              not_modified: true,
              app_id: typeof raw.app_id === 'string' && raw.app_id.trim() ? raw.app_id.trim() : appId,
              etag: etag || opts?.ifNoneMatch?.trim() || '',
              response: null,
            };
          }
          const normalized: ExtensionViewSpecResponse = {
            app_id: typeof raw.app_id === 'string' && raw.app_id.trim() ? raw.app_id.trim() : appId,
            etag,
            has_view_spec: Boolean(raw.has_view_spec),
            ui_mode:
              raw.ui_mode === 'view_spec' || raw.ui_mode === 'legacy_panel' || raw.ui_mode === 'none'
                ? raw.ui_mode
                : raw.has_view_spec
                  ? 'view_spec'
                  : 'none',
            slots: Array.isArray(raw.slots) ? raw.slots.map(String) : [],
            version:
              typeof raw.version === 'string'
                ? raw.version
                : raw.version === null
                  ? null
                  : undefined,
            view_spec:
              raw.view_spec && typeof raw.view_spec === 'object'
                ? (raw.view_spec as Record<string, unknown>)
                : null,
            views:
              raw.views && typeof raw.views === 'object' && !Array.isArray(raw.views)
                ? (raw.views as Record<string, Record<string, unknown>>)
                : {},
          };
          return {
            not_modified: false,
            app_id: normalized.app_id,
            etag,
            response: normalized,
          };
        }
        return await api.getExtensionViewSpec(appId, {
          slot: opts?.slot,
          ifNoneMatch: opts?.ifNoneMatch,
          silent: opts?.silent,
        });
      } catch {
        // Gracefully fall back to legacy panel calls when view-spec is unavailable
        return null;
      } finally {
        endLoading();
      }
    },
    [appId]
  );

  const refreshBillingWallet = useCallback(async () => {
    if (appId !== 'billing' || isPreviewRuntime()) return;
    try {
      const w = await api.getWallet({ silent: true });
      setLiveWallet({
        balance: w.balance,
        plan: w.plan,
        status: w.status,
      });
    } catch {
      // keep shell wallet summary if available
    }
  }, [appId]);

  const loadRightPanel = useCallback(
    async (fnOverride?: string, params: Record<string, unknown> = {}, opts?: { bypassCache?: boolean }) => {
      const rightSlot = panelsRef.current.right;
      const fnName = fnOverride || rightSlot?.fnName;
      if (!fnName) return;
      const cached = opts?.bypassCache
        ? null
        : getCachedExtPanel(appId, fnName, params, { ownerId: cacheOwnerId });
      if (cached) {
        setRightUi(cached.node);
        if (cached.fresh) {
          setRightLoading(false);
          return;
        }
      } else {
        setRightLoading(true);
      }
      try {
        const res = await callExtensionRaw(fnName, params, { silent: Boolean(cached) });
        const ui = extractDeclarativeUiNode(res);
        if (ui) {
          setRightViewSpec(null);
          setCachedExtPanel(appId, fnName, params, ui, { ownerId: cacheOwnerId });
          setRightUi(ui);
        } else {
          const spec = extractViewSpec(res);
          if (spec) {
            setRightUi(null);
            setRightViewSpec(spec);
          } else if (!cached) {
            const errMsg = extractResponseError(res);
            if (errMsg) setError(errMsg);
          }
        }
      } catch (err) {
        if (!cached) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setRightLoading(false);
      }
    },
    [appId, cacheOwnerId, callExtensionRaw]
  );

  // the app list is re-read every few seconds and hands a new object each time: the view reloads only when the
  // app itself changes (owner 12-18: "Billing reloads every 10-15 seconds while I touch nothing")
  const appMetaRef = useRef(appMeta);
  appMetaRef.current = appMeta;
  const titleRef = useRef(title);
  titleRef.current = title;
  const appUiKey = JSON.stringify(appMeta?.ui ?? null);
  const loadInitialView = useCallback(async (opts?: { bypassCache?: boolean }) => {
    const seq = ++loadSeqRef.current;
    const bypassCache = Boolean(opts?.bypassCache);
    if (bypassCache) {
      invalidateExtPanelCache(appId, cacheOwnerId);
    }

    setError(null);
    setNotice(null);
    setLeftViewSpec(null);
    setCenterViewSpec(null);
    setRightUi(null);
    setRightViewSpec(null);
    setRightOpen(false);
    setBillingSection('account');

    if (isPreviewRuntime()) {
      setLeftUi(null);
      if (appId === 'billing') {
        setCenterUi(null);
        setCenterViewSpec({
          schema_version: 1,
          view_id: 'preview-billing-invoices',
          title: locale === 'ru' ? 'Недавние списания и инвойсы' : 'Recent Invoices & Ledger',
          layout: 'dashboard',
          blocks: [
            {
              id: 'billing-invoices-table',
              kind: 'table',
              title: locale === 'ru' ? 'История операций' : 'Billing Activity',
              source: {
                kind: 'static',
                data: [
                  { id: 'INV-2027-01', date: '2027-01-01', provider: 'Stripe', amount: '$29.00', status: 'paid' },
                  { id: 'INV-2026-12', date: '2026-12-18', provider: 'PayPal', amount: '$10.00', status: 'paid' },
                  { id: 'INV-2026-11', date: '2026-11-30', provider: 'Cryptomus', amount: '$45.00', status: 'paid' },
                ],
              },
              columns: [
                { key: 'id', label: 'Invoice', kind: 'text' },
                { key: 'date', label: 'Date', kind: 'text' },
                { key: 'provider', label: 'Provider', kind: 'badge' },
                { key: 'amount', label: 'Amount', kind: 'text', align: 'right' },
                { key: 'status', label: 'Status', kind: 'badge' },
              ],
            },
          ],
        });
      } else {
        setCenterViewSpec(null);
        setCenterUi({
          id: `preview-${appId}`,
          type: 'Card',
          props: {
            title: titleRef.current,
            subtitle: appId,
            content: {
              id: 'preview-text',
              type: 'Text',
              props: {
                text: tx('extAppView.native_desktop_screen_for_rendered', { title: titleRef.current }),
              },
            },
          },
        } as UINode);
      }
      setLoading(false);
      return;
    }

    // Fast SWR pre-check using cached Zero-Worker ViewSpec or already-known panel manifest (0 ms paint)
    const optimisticViewSpecHit = !bypassCache
      ? getCachedExtViewSpec(appId, { ownerId: cacheOwnerId })
      : null;
    const optimisticViewSlots = resolveViewSpecSlots(optimisticViewSpecHit?.response);
    const hasOptimisticViewSpec = Boolean(
      optimisticViewSlots.left || optimisticViewSlots.center || optimisticViewSlots.right
    );

    const optimisticPanels = resolveExtensionPanels(appId, appMetaRef.current?.ui);
    const optimisticPrimarySlot =
      optimisticPanels.center ||
      optimisticPanels.overlay ||
      (!optimisticPanels.left ? optimisticPanels.right : undefined);
    const optimisticPrimaryParams =
      appId === 'billing' && optimisticPrimarySlot?.fnName === '__panel__dashboard'
        ? { section: 'account' }
        : {};
    const optimisticLeftHit =
      !bypassCache && !hasOptimisticViewSpec && optimisticPanels.left
        ? getCachedExtPanel(appId, optimisticPanels.left.fnName, {}, { ownerId: cacheOwnerId })
        : null;
    const optimisticPrimaryHit =
      !bypassCache && !hasOptimisticViewSpec && optimisticPrimarySlot
        ? getCachedExtPanel(
            appId,
            optimisticPrimarySlot.fnName,
            optimisticPrimaryParams,
            { ownerId: cacheOwnerId }
          )
        : null;

    if (hasOptimisticViewSpec) {
      setLeftUi(null);
      setCenterUi(null);
      setLeftViewSpec(optimisticViewSlots.left);
      setCenterViewSpec(optimisticViewSlots.center ?? (!optimisticViewSlots.center && !optimisticViewSlots.right ? optimisticViewSlots.left : null));
      if (!optimisticViewSlots.center && !optimisticViewSlots.right && optimisticViewSlots.left) {
        setLeftViewSpec(null);
      }
      setRightViewSpec(optimisticViewSlots.right);
      setLoading(false);
    } else if (optimisticLeftHit || optimisticPrimaryHit) {
      if (optimisticLeftHit) {
        if (optimisticPrimarySlot) {
          setLeftUi(optimisticLeftHit.node);
        } else {
          setCenterUi(optimisticLeftHit.node);
        }
      }
      if (optimisticPrimaryHit) {
        setCenterUi(optimisticPrimaryHit.node);
      }
      setLoading(false);
    } else {
      setLeftUi(null);
      setCenterUi(null);
      setLoading(true);
    }

    try {
      const [meta, viewSpecResult] = await Promise.all([
        resolveExtensionRuntimeMeta(appId, apps, bypassCache),
        optimisticViewSpecHit?.fresh && !bypassCache
          ? Promise.resolve<ExtensionViewSpecFetchResult | null>({
              not_modified: true,
              app_id: appId,
              etag: optimisticViewSpecHit.etag,
              response: optimisticViewSpecHit.response,
            })
          : fetchExtensionViewSpecRaw({
              ifNoneMatch: !bypassCache ? optimisticViewSpecHit?.etag : undefined,
              silent: Boolean(hasOptimisticViewSpec || optimisticLeftHit || optimisticPrimaryHit),
            }),
      ]);
      if (loadSeqRef.current !== seq) return;
      setRuntimeMeta(meta);
      const resolved = resolveExtensionPanels(appId, meta?.ui || appMetaRef.current?.ui);
      setPanels(resolved);
      panelsRef.current = resolved;

      if (appId === 'billing') {
        void refreshBillingWallet();
      }

      // Zero-Worker fast path: render canonical ViewSpec from GET /v1/extensions/{ext_id}/view-spec
      // with ETag/304 conditional caching without invoking Python workers.
      let resolvedViewSpecResp: ExtensionViewSpecResponse | null = null;
      if (viewSpecResult?.not_modified) {
        resolvedViewSpecResp =
          touchCachedExtViewSpec(appId, viewSpecResult.etag, { ownerId: cacheOwnerId }) ??
          optimisticViewSpecHit?.response ??
          null;
      } else if (viewSpecResult?.response) {
        resolvedViewSpecResp = viewSpecResult.response;
        setCachedExtViewSpec(appId, viewSpecResult.etag, viewSpecResult.response, {
          ownerId: cacheOwnerId,
        });
      }

      const zeroWorkerSlots = resolveViewSpecSlots(resolvedViewSpecResp);
      if (zeroWorkerSlots.left || zeroWorkerSlots.center || zeroWorkerSlots.right) {
        setLeftUi(null);
        setCenterUi(null);
        setRightUi(null);
        if (zeroWorkerSlots.center) {
          setLeftViewSpec(zeroWorkerSlots.left);
          setCenterViewSpec(zeroWorkerSlots.center);
          setRightViewSpec(zeroWorkerSlots.right);
        } else if (zeroWorkerSlots.left) {
          setLeftViewSpec(null);
          setCenterViewSpec(zeroWorkerSlots.left);
          setRightViewSpec(zeroWorkerSlots.right);
        } else {
          setLeftViewSpec(null);
          setCenterViewSpec(zeroWorkerSlots.right);
          setRightViewSpec(null);
        }
        return;
      }

      const hasLeft = Boolean(resolved.left);
      const hasCenter = Boolean(resolved.center);
      const hasOverlay = Boolean(resolved.overlay);
      const hasRightOnly = !hasLeft && !hasCenter && !hasOverlay && Boolean(resolved.right);

      if (hasLeft || hasCenter || hasOverlay || hasRightOnly) {
        type SlotTarget = {
          kind: 'left' | 'primary';
          fnName: string;
          params: Record<string, unknown>;
          cached: ReturnType<typeof getCachedExtPanel>;
        };

        const targets: SlotTarget[] = [];
        if (resolved.left) {
          const leftFn = resolved.left.fnName;
          lastLeftCallRef.current = { fn: leftFn, params: {} };
          targets.push({
            kind: 'left',
            fnName: leftFn,
            params: {},
            cached: bypassCache
              ? null
              : getCachedExtPanel(appId, leftFn, {}, { ownerId: cacheOwnerId }),
          });
        }

        const primarySlot = resolved.center || resolved.overlay || (hasRightOnly ? resolved.right : undefined);
        if (primarySlot) {
          const primaryFn = primarySlot.fnName;
          const primaryParams =
            appId === 'billing' && primaryFn === '__panel__dashboard'
              ? { section: 'account' }
              : {};
          lastCenterCallRef.current = { fn: primaryFn, params: primaryParams };
          targets.push({
            kind: 'primary',
            fnName: primaryFn,
            params: primaryParams,
            cached: bypassCache
              ? null
              : getCachedExtPanel(appId, primaryFn, primaryParams, { ownerId: cacheOwnerId }),
          });
        }

        let loadedAnyUi = false;
        let lastErr: string | null = null;
        const applySlotNode = (target: SlotTarget, ui: UINode) => {
          loadedAnyUi = true;
          if (target.kind === 'left') {
            if (hasCenter || hasOverlay) {
              setLeftViewSpec(null);
              setLeftUi(ui);
            } else {
              setCenterViewSpec(null);
              setCenterUi(ui);
              lastCenterCallRef.current = { fn: target.fnName, params: target.params };
            }
          } else {
            setCenterViewSpec(null);
            setCenterUi(ui);
          }
        };

        const applySlotViewSpec = (target: SlotTarget, spec: ViewSpec) => {
          loadedAnyUi = true;
          if (target.kind === 'left') {
            if (hasCenter || hasOverlay) {
              setLeftUi(null);
              setLeftViewSpec(spec);
            } else {
              setCenterUi(null);
              setCenterViewSpec(spec);
              lastCenterCallRef.current = { fn: target.fnName, params: target.params };
            }
          } else {
            setCenterUi(null);
            setCenterViewSpec(spec);
          }
        };

        const toFetch: SlotTarget[] = [];
        for (const target of targets) {
          if (target.cached) {
            applySlotNode(target, target.cached.node);
            if (!target.cached.fresh) {
              toFetch.push(target);
            }
          } else {
            toFetch.push(target);
          }
        }

        if (loadedAnyUi) {
          setLoading(false);
        }

        if (toFetch.length === 0) {
          return;
        }

        const silentRevalidate = toFetch.every((t) => Boolean(t.cached));
        const applySlotResponse = (target: SlotTarget, res: Record<string, unknown>) => {
          if (loadSeqRef.current !== seq) return;
          const ui = extractDeclarativeUiNode(res);
          if (ui) {
            setCachedExtPanel(appId, target.fnName, target.params, ui, { ownerId: cacheOwnerId });
            applySlotNode(target, ui);
          } else {
            const spec = extractViewSpec(res);
            if (spec) {
              applySlotViewSpec(target, spec);
            } else {
              const errMsg = extractResponseError(res);
              if (errMsg) lastErr = errMsg;
            }
          }
        };

        // Prefer progressive NDJSON streaming (POST /v1/extensions/{app_id}/batch/stream) when fetching 2+ slots,
        // falling back cleanly to POST /v1/extensions/{app_id}/batch and individual /call for any remaining slots.
        let remainingTargets = toFetch;
        if (toFetch.length > 1) {
          const delivered = await callExtensionBatchStreamRaw(
            toFetch.map((t) => ({ function: t.fnName, params: t.params })),
            (idx, payload) => {
              if (loadSeqRef.current !== seq) return;
              const target = toFetch[idx];
              if (!target) return;
              applySlotResponse(target, payload);
              if (loadedAnyUi) {
                setLoading(false);
              }
            },
            { silent: silentRevalidate }
          );
          if (loadSeqRef.current !== seq) return;
          remainingTargets = toFetch.filter((_, idx) => !delivered.has(idx));
        }

        let batchHandled = remainingTargets.length === 0;
        if (remainingTargets.length > 1) {
          const batchRes = await callExtensionBatchRaw(
            remainingTargets.map((t) => ({ function: t.fnName, params: t.params })),
            { silent: silentRevalidate }
          );
          if (loadSeqRef.current !== seq) return;
          if (batchRes && batchRes.length === remainingTargets.length) {
            batchHandled = true;
            for (let i = 0; i < remainingTargets.length; i += 1) {
              applySlotResponse(remainingTargets[i], batchRes[i]);
            }
          }
        }

        if (!batchHandled && remainingTargets.length > 0) {
          await Promise.all(
            remainingTargets.map((target) =>
              callExtensionRaw(target.fnName, target.params, { silent: Boolean(target.cached) })
                .then((res) => applySlotResponse(target, res))
                .catch((err) => {
                  lastErr = err instanceof Error ? err.message : String(err);
                })
            )
          );
        }

        if (loadSeqRef.current === seq && !loadedAnyUi && lastErr) {
          setError(lastErr);
        }
        return;
      }

      // Extension declares no ui.panels (e.g. thoughts or headless tool extension):
      // probe standard __panel__dashboard once silently; if none, show clean Tools overview card.
      try {
        const cachedDash = bypassCache
          ? null
          : getCachedExtPanel(appId, '__panel__dashboard', {}, { ownerId: cacheOwnerId });
        if (cachedDash) {
          lastCenterCallRef.current = { fn: '__panel__dashboard', params: {} };
          setCenterUi(cachedDash.node);
          setLoading(false);
          if (cachedDash.fresh) return;
        }
        const res = await callExtensionRaw('__panel__dashboard', {}, { silent: Boolean(cachedDash) });
        if (loadSeqRef.current !== seq) return;
        const ui = extractDeclarativeUiNode(res);
        if (ui) {
          setCachedExtPanel(appId, '__panel__dashboard', {}, ui, { ownerId: cacheOwnerId });
          lastCenterCallRef.current = { fn: '__panel__dashboard', params: {} };
          setCenterUi(ui);
        }
      } catch {
        // Fallback overview card handles tool-only extensions cleanly
      }
    } catch (err) {
      if (
        loadSeqRef.current === seq &&
        !hasOptimisticViewSpec &&
        !optimisticLeftHit &&
        !optimisticPrimaryHit
      ) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (loadSeqRef.current === seq) {
        setLoading(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- appMeta and title are read through refs; appUiKey says
    // when the app really changed
  }, [
    appId,
    appUiKey,
    cacheOwnerId,
    callExtensionBatchRaw,
    callExtensionRaw,
    fetchExtensionViewSpecRaw,
    locale,
    refreshBillingWallet,
  ]);

  useEffect(() => {
    void loadInitialView();
  }, [loadInitialView]);

  const classifyTargetSlot = (fnName: string): PanelSlotKey | 'tool' => {
    const p = panelsRef.current;
    if (p.left && fnName === p.left.fnName) {
      return p.center || p.overlay ? 'left' : 'center';
    }
    if (p.center && fnName === p.center.fnName) return 'center';
    if (p.overlay && fnName === p.overlay.fnName) return 'overlay';
    if (p.right && fnName === p.right.fnName) return 'right';
    if (fnName.startsWith('__panel__')) return 'center';
    return 'tool';
  };

  const invokeAction = useCallback(
    async (fnName: string, params: Record<string, unknown> = {}) => {
      if (isPreviewRuntime()) return;
      setActionBusy(true);
      setError(null);
      setNotice(null);

      try {
        // Intercept Billing's native __checkout__ action (first-time subscription checkout)
        if (fnName === '__checkout__') {
          let plan =
            typeof params.plan === 'string' && params.plan.trim()
              ? params.plan.trim().toLowerCase()
              : '';
          if (!plan) {
            try {
              const plans = await api.getBillingPlans({ silent: true });
              const firstPaid = plans
                .filter((p) => p.is_public !== false && p.is_active !== false && p.price > 0)
                .sort((a, b) => (a.sort_order ?? 999) - (b.sort_order ?? 999))[0];
              if (firstPaid?.name) {
                plan = firstPaid.name.toLowerCase();
              }
            } catch {
              // fallback to canonical entry Vault plan slug when plans endpoint is temporarily unreachable
            }
          }
          if (!plan) {
            plan = 'vault_1gb';
          }
          const period =
            typeof params.period === 'string' && params.period.trim()
              ? params.period.trim().toLowerCase()
              : 'monthly';
          const provider =
            typeof params.provider === 'string' && params.provider.trim()
              ? params.provider.trim().toLowerCase()
              : undefined;
          const panelBase = (shell?.settings?.panel_url || DEFAULT_PANEL_URL).replace(/\/+$/, '');
          const panelCheckoutUrl = `${panelBase}/billing?checkout=1&plan=${encodeURIComponent(plan)}&period=${encodeURIComponent(period)}${provider ? `&provider=${encodeURIComponent(provider)}` : ''}`;
          try {
            const checkoutRes = await api.createBillingCheckoutSession(plan, period, provider);
            const targetUrl =
              (typeof checkoutRes.checkout_url === 'string' && checkoutRes.checkout_url.trim()) ||
              (typeof checkoutRes.url === 'string' && checkoutRes.url.trim()) ||
              panelCheckoutUrl;
            await openExternalUrl(targetUrl);
            setNotice(
              tx('extAppView.secure_stripe_checkout_opened_in')
            );
          } catch {
            // If direct checkout endpoint requires browser embedded elements, route seamlessly to web panel billing checkout
            await openExternalUrl(panelCheckoutUrl);
            setNotice(
              tx('extAppView.opened_imperal_web_panel_subscription')
            );
          }
          return;
        }

        if (
          appId === 'billing' &&
          fnName === '__panel__dashboard' &&
          typeof params.section === 'string' &&
          (params.section === 'account' ||
            params.section === 'invoices' ||
            params.section === 'analytics')
        ) {
          setBillingSection(params.section);
        }

        const slot = classifyTargetSlot(fnName);
        if (slot === 'tool') {
          invalidateExtPanelCache(appId, cacheOwnerId);
        }
        const res = await callExtensionRaw(fnName, params);

        const redirectUrl = extractActionRedirectUrl(res);
        if (redirectUrl) {
          void openExternalUrl(redirectUrl);
          setNotice(
            tx('extAppView.opened_secure_checkout_authorization_page')
          );
        }

        const errMsg = extractResponseError(res);
        if (errMsg) {
          setError(errMsg);
          return;
        }

        // Surface 2-step confirmation gates clearly if a money/destructive action returns one
        const dataObj =
          res?.data && typeof res.data === 'object'
            ? (res.data as Record<string, unknown>)
            : res;
        const gateId =
          typeof dataObj?.confirmation_id === 'string'
            ? dataObj.confirmation_id
            : typeof res?.confirmation_id === 'string'
              ? res.confirmation_id
              : '';
        const requiresPanelRelease = Boolean(
          dataObj?.requires_panel_release || res?.requires_panel_release
        );
        if (gateId) {
          setNotice(
            requiresPanelRelease
              ? tx('extAppView.this_payment_operation_requires_2')
              : tx('extAppView.a_2_step_confirmation_request')
          );
        }

        const ui = extractDeclarativeUiNode(res);
        const spec = ui ? null : extractViewSpec(res);
        if (slot === 'left') {
          lastLeftCallRef.current = { fn: fnName, params };
          if (ui) {
            setLeftViewSpec(null);
            setCachedExtPanel(appId, fnName, params, ui, { ownerId: cacheOwnerId });
            setLeftUi(ui);
          } else if (spec) {
            setLeftUi(null);
            setLeftViewSpec(spec);
          }
          return;
        }
        if (slot === 'right') {
          if (ui) {
            setRightViewSpec(null);
            setCachedExtPanel(appId, fnName, params, ui, { ownerId: cacheOwnerId });
            setRightUi(ui);
            setRightOpen(true);
          } else if (spec) {
            setRightUi(null);
            setRightViewSpec(spec);
            setRightOpen(true);
          }
          return;
        }
        if (slot === 'center' || slot === 'overlay') {
          lastCenterCallRef.current = { fn: fnName, params };
          if (ui) {
            setCenterViewSpec(null);
            setCachedExtPanel(appId, fnName, params, ui, { ownerId: cacheOwnerId });
            setCenterUi(ui);
          } else if (spec) {
            setCenterUi(null);
            setCenterViewSpec(spec);
          }
          if (typeof window !== 'undefined' && window.innerWidth < 768) {
            setLeftOpen(false);
          }
          return;
        }

        // Mutating tool call (e.g. buy_tokens, change_plan, create_note, save_secret)
        const msg = extractResponseMessage(res);
        if (msg) {
          setNotice(msg);
        } else if (!redirectUrl && !gateId) {
          setNotice(tx('extAppView.action_completed'));
        }

        if (ui) {
          setCenterViewSpec(null);
          setCachedExtPanel(
            appId,
            lastCenterCallRef.current.fn,
            lastCenterCallRef.current.params,
            ui,
            { ownerId: cacheOwnerId }
          );
          setCenterUi(ui);
        } else if (spec) {
          setCenterUi(null);
          setCenterViewSpec(spec);
        } else {
          // Refresh active panels to reflect the mutation
          const refreshes: Array<Promise<void>> = [];
          if (lastCenterCallRef.current.fn) {
            const centerFn = lastCenterCallRef.current.fn;
            const centerParams = lastCenterCallRef.current.params;
            refreshes.push(
              callExtensionRaw(centerFn, centerParams)
                .then((r) => {
                  const nextUi = extractDeclarativeUiNode(r);
                  if (nextUi) {
                    setCachedExtPanel(appId, centerFn, centerParams, nextUi, {
                      ownerId: cacheOwnerId,
                    });
                    setCenterUi(nextUi);
                  }
                })
                .catch(() => {})
            );
          }
          if (lastLeftCallRef.current && (panelsRef.current.center || panelsRef.current.overlay)) {
            const leftFn = lastLeftCallRef.current.fn;
            const leftParams = lastLeftCallRef.current.params;
            refreshes.push(
              callExtensionRaw(leftFn, leftParams)
                .then((r) => {
                  const nextUi = extractDeclarativeUiNode(r);
                  if (nextUi) {
                    setCachedExtPanel(appId, leftFn, leftParams, nextUi, {
                      ownerId: cacheOwnerId,
                    });
                    setLeftUi(nextUi);
                  }
                })
                .catch(() => {})
            );
          }
          if (rightOpen && panelsRef.current.right) {
            refreshes.push(loadRightPanel(undefined, {}, { bypassCache: true }));
          }
          await Promise.all(refreshes);
        }

        if (appId === 'billing') {
          void refreshBillingWallet();
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setActionBusy(false);
      }
    },
    [
      appId,
      cacheOwnerId,
      callExtensionRaw,
      locale,
      loadRightPanel,
      refreshBillingWallet,
      rightOpen,
      shell?.settings?.panel_url,
    ]
  );

  const handleLoadDeferred = useCallback<OnLoadDeferredFn>(
    async (action, context) => {
      if (isPreviewRuntime() || context.signal.aborted) return null;
      const fnName = (action.function || action.action || '').trim();
      if (!fnName) return null;
      const params = mergeDeclarativeActionParams(action);
      const cached = getCachedExtPanel(appId, fnName, params, { ownerId: cacheOwnerId });
      if (cached?.fresh) {
        return cached.node;
      }

      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (context.signal.aborted) return null;
        try {
          const res = await callExtensionRaw(fnName, params, {
            signal: context.signal,
            silent: true,
          });
          if (context.signal.aborted) return null;
          const errMsg = extractResponseError(res);
          if (errMsg) {
            throw new Error(errMsg);
          }
          const ui = extractDeclarativeUiNode(res);
          if (ui) {
            setCachedExtPanel(appId, fnName, params, ui, { ownerId: cacheOwnerId });
            return ui;
          }
          return cached?.node ?? null;
        } catch (err) {
          lastErr = err;
          if (context.signal.aborted || attempt === 1) break;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 250);
            context.signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true }
            );
          });
        }
      }
      if (cached?.node) return cached.node;
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || 'Failed to load section'));
    },
    [appId, cacheOwnerId, callExtensionRaw]
  );

  const handleUploadFiles = useCallback(
    async (
      files: Array<{ client_id: string; file: File }>,
      context: UploadFilesContext
    ): Promise<UploadedFileRef[]> => {
      return uploadDeclarativeFiles(files, context, { appId, ownerId: cacheOwnerId });
    },
    [appId, cacheOwnerId]
  );

  // Zero-Worker ViewSpec host callbacks (strictly over mounted Auth Gateway `/v1/extensions/{app_id}/call`)
  const handleFetchViewSource = useCallback<OnFetchViewSourceFn>(
    async (source, context) => {
      if (isPreviewRuntime() || context.signal.aborted) return source.data ?? null;
      if (source.kind === 'static') {
        return source.data ?? null;
      }
      if (source.kind === 'signal') {
        const key = source.signal_key?.trim();
        return key ? (viewSignalValues[key] ?? null) : null;
      }
      const fnName =
        source.command?.trim() ||
        (source.kind === 'secret_status'
          ? '__secrets_status__'
          : source.collection?.trim()
            ? `__query__${source.collection.trim()}`
            : '');
      if (!fnName) {
        return source.data ?? null;
      }
      const params: Record<string, unknown> = {
        ...(source.filters || {}),
      };
      if (source.collection) params.collection = source.collection;
      if (source.sort) params.sort = source.sort;
      if (typeof source.limit === 'number') params.limit = source.limit;
      const res = await callExtensionRaw(fnName, params, {
        signal: context.signal,
        silent: true,
      });
      const errMsg = extractResponseError(res);
      if (errMsg) {
        throw new Error(errMsg);
      }
      return res.data !== undefined ? res.data : res;
    },
    [callExtensionRaw, viewSignalValues]
  );

  const handleExecuteViewCommand = useCallback<OnExecuteViewCommandFn>(
    async (command, params) => {
      if (isPreviewRuntime()) return { ok: true };
      setActionBusy(true);
      setError(null);
      setNotice(null);
      try {
        const res = await callExtensionRaw(command, params);
        const redirectUrl = extractActionRedirectUrl(res);
        if (redirectUrl) {
          void openExternalUrl(redirectUrl);
          setNotice(tx('extAppView.opened_secure_checkout_authorization_page'));
        }
        const errMsg = extractResponseError(res);
        if (errMsg) {
          setError(errMsg);
          return { ok: false, error: errMsg };
        }
        const dataObj =
          res.data && typeof res.data === 'object' ? (res.data as Record<string, unknown>) : undefined;
        const panelBase = (shell?.settings?.panel_url || DEFAULT_PANEL_URL).replace(/\/+$/, '');
        const rawNav =
          typeof res.navigate_to === 'string'
            ? res.navigate_to
            : typeof dataObj?.navigate_to === 'string'
              ? dataObj.navigate_to
              : undefined;
        const safeNav = rawNav ? resolveSafeExternalActionUrl(rawNav, panelBase) : null;
        const emitSignals =
          res.emit_signals && typeof res.emit_signals === 'object'
            ? (res.emit_signals as Record<string, unknown>)
            : dataObj?.emit_signals && typeof dataObj.emit_signals === 'object'
              ? (dataObj.emit_signals as Record<string, unknown>)
              : undefined;
        if (emitSignals) {
          setViewSignalValues((prev) => ({ ...prev, ...emitSignals }));
        }
        const msg = extractResponseMessage(res);
        if (msg) setNotice(msg);
        if (appId === 'billing') {
          void refreshBillingWallet();
        }
        const result: CommandResult = {
          ok: res.ok !== false && res.status !== 'error',
          message: msg ?? undefined,
          data: res.data !== undefined ? res.data : res,
          refresh_views: Array.isArray(res.refresh_views)
            ? (res.refresh_views as string[])
            : Array.isArray(dataObj?.refresh_views)
              ? (dataObj.refresh_views as string[])
              : undefined,
          navigate_to: safeNav,
          emit_signals: emitSignals,
          file_refs: Array.isArray(res.file_refs)
            ? (res.file_refs as string[])
            : Array.isArray(dataObj?.file_refs)
              ? (dataObj.file_refs as string[])
              : undefined,
          effects: Array.isArray(res.effects) ? (res.effects as CommandResult['effects']) : undefined,
        };
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        return { ok: false, error: msg };
      } finally {
        setActionBusy(false);
      }
    },
    [appId, callExtensionRaw, refreshBillingWallet, shell?.settings?.panel_url]
  );

  const handleViewNavigate = useCallback(
    (url: string) => {
      const panelBase = (shell?.settings?.panel_url || DEFAULT_PANEL_URL).replace(/\/+$/, '');
      const safeUrl = resolveSafeExternalActionUrl(url, panelBase);
      if (safeUrl) {
        void openExternalUrl(safeUrl);
      }
    },
    [shell?.settings?.panel_url]
  );

  const handleViewFileOpen = useCallback<OnViewFileOpenFn>(
    (fileId) => {
      const cleanId = fileId.trim();
      if (!cleanId) return;
      const panelBase = (shell?.settings?.panel_url || DEFAULT_PANEL_URL).replace(/\/+$/, '');
      const candidate =
        cleanId.startsWith('https://') || cleanId.startsWith('http://') || cleanId.startsWith('/')
          ? cleanId
          : `${panelBase}/files?file=${encodeURIComponent(cleanId)}`;
      const safeUrl = resolveSafeExternalActionUrl(candidate, panelBase);
      if (safeUrl) {
        void openExternalUrl(safeUrl);
      }
    },
    [shell?.settings?.panel_url]
  );

  const handleViewRefresh = useCallback(() => {
    void loadInitialView({ bypassCache: true });
  }, [loadInitialView]);

  const handleViewEmitSignals = useCallback((signals: Record<string, unknown>) => {
    setViewSignalValues((prev) => ({ ...prev, ...signals }));
  }, []);

  const handleViewConfirm = useCallback(
    (message: string, action: ViewAction) => {
      return handleDeclarativeConfirm(message || action.confirm || action.label);
    },
    [handleDeclarativeConfirm]
  );

  const handleAction = useCallback(
    (action: UIAction) => {
      if (action.action === 'open' || action.action === 'navigate') {
        const target =
          (typeof action.params?.url === 'string' && action.params.url) ||
          (typeof action.params?.path === 'string' && action.params.path) ||
          (action as { url?: string }).url ||
          (action as { path?: string }).path;
        if (target) {
          const panelBase = (shell?.settings?.panel_url || DEFAULT_PANEL_URL).replace(/\/+$/, '');
          const safeUrl = resolveSafeExternalActionUrl(target, panelBase);
          if (safeUrl) {
            void openExternalUrl(safeUrl);
          }
        }
        return;
      }

      const fnName = action.function || action.action || lastCenterCallRef.current.fn;
      if (!fnName) return;
      const mergedParams = mergeDeclarativeActionParams(action);
      if (mergedParams.file_ref && typeof mergedParams.file_ref === 'object') {
        const normalizedFile = normalizeFileRef(mergedParams.file_ref);
        if (normalizedFile) {
          Object.assign(
            mergedParams,
            buildExtensionFileTransferParams(normalizedFile, mergedParams)
          );
        }
      }
      void invokeAction(fnName, mergedParams);
    },
    [invokeAction, shell?.settings?.panel_url]
  );

  const walletBalance = liveWallet?.balance ?? shell?.wallet?.balance ?? shell?.user.balance_tokens ?? shell?.user.balance;
  const walletPlan = liveWallet?.plan ?? shell?.wallet?.plan ?? shell?.user.plan;
  const hasSplitSidebar = Boolean(
    (leftUi || leftViewSpec) && (centerUi || centerViewSpec || panels.center || panels.overlay)
  );
  const hasRightDrawer = Boolean(
    rightViewSpec || (panels.right && (panels.left || panels.center || panels.overlay))
  );
  const tools = runtimeMeta?.tools || appMeta?.tools || [];
  useGlobalLoadingWhile(Boolean(loading || actionBusy || rightLoading));

  return (
    <div data-testid="ext-app-view" className="relative flex flex-col h-full w-full pane-app overflow-hidden">
      <header className="px-4 sm:px-6 py-3 border-b divide-hairline pane-panel flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <Button
            onClick={onBack}
            size="xs" className="shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{tx('extAppView.apps')}</span>
          </Button>

          {hasSplitSidebar && (
            <IconButton
              onClick={() => setLeftOpen((v) => !v)}
              variant="secondary"
              size="sm"
              pressed={leftOpen}
              className="shrink-0"
              title={panels.left?.title || (tx('extAppView.sidebar'))}
              label={tx('extAppView.toggle_sidebar')}
              icon={<PanelLeft className="h-3.5 w-3.5" />}
            />
          )}

          <DeclarativeRenderer
            node={{
              id: `ext-header-icon-${appId}`,
              type: 'appicon',
              props: { app_id: appId, display_name: title },
            }}
          />

          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h1
                className="text-sm font-semibold text-body truncate"
                title={appId}
                data-app-id={appId}
              >
                {title}
              </h1>
              {appId === 'billing' && typeof walletBalance === 'number' && (
                <span className="hidden sm:inline-flex items-center gap-1 badge badge-primary py-0.5 text-xs font-mono">
                  <Coins className="h-3 w-3 text-primary" />
                  <span>{walletBalance.toLocaleString()}</span>
                  {walletPlan && <span className="text-muted uppercase">· {walletPlan}</span>}
                </span>
              )}
            </div>
            {description && (
              <p className="text-xs text-muted truncate">{description}</p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {appId === 'billing' && (
            <div className="hidden md:flex">
              <SegmentedControl<'account' | 'invoices' | 'analytics'>
                size="xs"
                options={[
                  { value: 'account', label: tx('extAppView.overview_plan') },
                  { value: 'invoices', label: tx('extAppView.invoices') },
                  { value: 'analytics', label: tx('extAppView.analytics') },
                ]}
                value={billingSection}
                onValueChange={(sec) => {
                  setBillingSection(sec);
                  void invokeAction('__panel__dashboard', { section: sec });
                }}
              />
            </div>
          )}

          {hasRightDrawer && (
            <Chip
              selected={rightOpen}
              onClick={() => {
                const next = !rightOpen;
                setRightOpen(next);
                if (next && !rightUi && !rightViewSpec) {
                  void loadRightPanel();
                }
              }}
              leading={<KeyRound className="h-3.5 w-3.5" />}
            >
              <span className="hidden sm:inline">
                {panels.right?.title || (tx('extAppView.secrets'))}
              </span>
            </Chip>
          )}

          <Button
            onClick={() => void loadInitialView({ bypassCache: true })}
            disabled={loading || actionBusy}
            size="xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading || actionBusy ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">{tx('extAppView.refresh')}</span>
          </Button>

          <Button
            onClick={onOpenCloudPanel}
            size="xs"
            title={tx('extAppView.open_in_web_panel')}
          >
            <ExternalLink className="h-3.5 w-3.5 text-primary" />
            <span className="hidden sm:inline">{tx('extAppView.web_panel')}</span>
          </Button>
        </div>
      </header>

      <div className="relative flex-1 min-h-0 flex overflow-hidden">
        {hasSplitSidebar && leftOpen && (leftUi || leftViewSpec) && (
          <aside className="imp-ext-drawer-left">
            <div className="flex items-center justify-between gap-2 px-1 pb-2 mb-2 border-b divide-hairline">
              <span className="text-2xs font-semibold uppercase tracking-wider text-subtle truncate">
                {panels.left?.title || tx('extAppView.sidebar')}
              </span>
              <IconButton
                label={tx('extAppView.close')}
                icon={<X className="h-3.5 w-3.5" />}
                onClick={() => setLeftOpen(false)}
                size="xs"
                className="h-7 w-7 md:hidden"
              />
            </div>
            {leftViewSpec ? (
              <ViewSpecRenderer
                spec={leftViewSpec}
                onFetchSource={handleFetchViewSource}
                onExecuteCommand={handleExecuteViewCommand}
                onNavigate={handleViewNavigate}
                onFileOpen={handleViewFileOpen}
                onRefreshViews={handleViewRefresh}
                onEmitSignals={handleViewEmitSignals}
                onUploadFiles={handleUploadFiles}
                onConfirm={handleViewConfirm}
                signalValues={viewSignalValues}
                responsiveTables="auto"
              />
            ) : leftUi ? (
              <DeclarativeRenderer
                node={leftUi}
                onAction={handleAction}
                onConfirm={handleDeclarativeConfirm}
                onLoadDeferred={handleLoadDeferred}
                onUploadFiles={handleUploadFiles}
              />
            ) : null}
          </aside>
        )}

        <div className="imp-ext-stage-scroll p-4 sm:p-6">
          <div className="max-w-5xl mx-auto flex flex-col gap-4">
            {notice && (
              <UiAlert variant="info" title={tx('extAppView.done')} message={notice} />
            )}

            {error && (
              <UiAlert
                variant="warning"
                title={tx('extAppView.extension_notice')}
                message={error}
              />
            )}

            {appId === 'billing' && billingSection === 'account' && (
              <MobileModularBillingSection
                walletBalance={walletBalance}
                walletPlan={walletPlan}
                panelUrl={shell?.settings?.panel_url || DEFAULT_PANEL_URL}
                onBalanceChanged={() => void refreshBillingWallet()}
                onNotice={(msg) => setNotice(msg)}
                onError={(msg) => setError(msg)}
                onOpenCloudPanel={onOpenCloudPanel}
              />
            )}

            {loading ? (
              <div className="surface border p-5" data-testid="ext-center-loading-skeleton">
                <ViewSkeleton
                  hint={resolveSlotSkeletonHint(appId, 'center', lastCenterCallRef.current.params)}
                  title={title}
                />
              </div>
            ) : centerViewSpec ? (
              <div
                className={`surface p-4 sm:p-5 transition-opacity ${
 actionBusy ? 'opacity-75' : 'opacity-100'
 }`}
              >
                <ViewSpecRenderer
                  spec={centerViewSpec}
                  onFetchSource={handleFetchViewSource}
                  onExecuteCommand={handleExecuteViewCommand}
                  onNavigate={handleViewNavigate}
                  onFileOpen={handleViewFileOpen}
                  onRefreshViews={handleViewRefresh}
                  onEmitSignals={handleViewEmitSignals}
                  onUploadFiles={handleUploadFiles}
                  onConfirm={handleViewConfirm}
                  signalValues={viewSignalValues}
                  responsiveTables="auto"
                />
              </div>
            ) : centerUi ? (
              <div
                className={`surface p-4 sm:p-5 transition-opacity ${
 actionBusy ? 'opacity-75' : 'opacity-100'
 }`}
              >
                <DeclarativeRenderer
                  node={centerUi}
                  onAction={handleAction}
                  onConfirm={handleDeclarativeConfirm}
                  onLoadDeferred={handleLoadDeferred}
                  onUploadFiles={handleUploadFiles}
                />
              </div>
            ) : (
              <div className="surface border p-5 flex flex-col gap-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-body">{title}</h2>
                    <p className="text-xs text-muted mt-1 leading-relaxed">
                      {description ||
                        (tx('extAppView.this_extension_operates_via_webbee'))}
                    </p>
                  </div>
                  <Button variant="primary"
                    onClick={() => shell?.setActiveNav('conversation')}
                    size="xs" className="border shrink-0"
                  >
                    {tx('extAppView.use_in_chat')}
                  </Button>
                </div>

                {tools.length > 0 && (
                  <div className="flex flex-col gap-2 pt-3 border-t divide-hairline">
                    <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-subtle">
                      <Wrench className="h-3.5 w-3.5 text-primary" />
                      <span>
                        {tx('extAppView.available_tools', { toolsCount: tools.length })}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      {tools.slice(0, 24).map((tool) => (
                        <div
                          key={tool.name}
                          className="surface-raised p-2.5 flex flex-col gap-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-mono font-semibold text-body truncate">
                              {tool.name}
                            </span>
                            {typeof tool.price === 'number' && (
                              <span className="text-2xs font-mono text-muted shrink-0">
                                {tool.price === 0 ? 'free' : `${tool.price} cr`}
                              </span>
                            )}
                          </div>
                          {tool.description && (
                            <p className="text-xs text-muted line-clamp-2 leading-snug">
                              {tool.description}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {hasRightDrawer && rightOpen && (
          <aside className="imp-ext-drawer-right pane-panel">
            <div className="px-3.5 py-2.5 border-b divide-hairline flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-body truncate">
                {panels.right?.title || (tx('extAppView.settings_secrets'))}
              </span>
              <IconButton label={tx('extAppView.close')} icon={<X className="h-3.5 w-3.5" />}
                onClick={() => setRightOpen(false)}
                size="xs" className="h-7 w-7" />
            </div>
            <div className="imp-ext-drawer-scroll">
              {rightLoading ? (
                <div className="py-2" data-testid="ext-right-loading-skeleton">
                  <ViewSkeleton hint={resolveSlotSkeletonHint(appId, 'right')} />
                </div>
              ) : rightViewSpec ? (
                <ViewSpecRenderer
                  spec={rightViewSpec}
                  onFetchSource={handleFetchViewSource}
                  onExecuteCommand={handleExecuteViewCommand}
                  onNavigate={handleViewNavigate}
                  onFileOpen={handleViewFileOpen}
                  onRefreshViews={handleViewRefresh}
                  onEmitSignals={handleViewEmitSignals}
                  onUploadFiles={handleUploadFiles}
                  onConfirm={handleViewConfirm}
                  signalValues={viewSignalValues}
                  responsiveTables="auto"
                />
              ) : rightUi ? (
                <DeclarativeRenderer
                  node={rightUi}
                  onAction={handleAction}
                  onConfirm={handleDeclarativeConfirm}
                  onLoadDeferred={handleLoadDeferred}
                  onUploadFiles={handleUploadFiles}
                />
              ) : (
                <div className="text-xs text-muted">
                  {tx('extAppView.nothing_to_display')}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {pendingConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="ext-confirm-dialog"
          className="fixed inset-0 z-[90] flex items-center justify-center scrim backdrop-blur-[2px] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) settleConfirm(false);
          }}
        >
          <div className="w-full max-w-md surface-overlay border p-5 flex flex-col gap-4">
            <div className="flex items-start gap-3">
              <span className="h-9 w-9 card-shape state-selected inline-flex items-center justify-center text-primary shrink-0">
                <ShieldCheck className="h-4.5 w-4.5" />
              </span>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-body">
                  {tx('extAppView.confirm_action')}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-muted whitespace-pre-wrap">
                  {pendingConfirm.message}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                data-testid="ext-confirm-cancel"
                onClick={() => settleConfirm(false)}
                className="text-sm"
              >
                {tx('extAppView.cancel')}
              </Button>
              <Button variant="primary"
                data-testid="ext-confirm-accept"
                onClick={() => settleConfirm(true)}
                className="border text-sm transition-opacity"
              >
                {tx('extAppView.confirm')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
