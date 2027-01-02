import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { UIAction } from '@imperal/ui-kit';
import { invokeCommand, isTauriEnvironment } from '../../lib/bridge';
import {
  MAX_UNIFIED_FILE_UPLOAD_BYTES,
  createAttachmentPreviewUrl,
  deleteFile,
  revokeAttachmentPreviewUrl,
  uploadFile,
} from '../../lib/files';
import type { ChatFileUploadResult } from '../../types';
import type {
  PendingUploadFileParam,
  UploadStatusMap,
  UploadedAttachmentEntry,
} from './conversationHelpers';

export interface UseChatAttachmentsOptions {
  conversationId?: string;
  isRu: boolean;
  t: (key: string) => string;
  setError: (msg: string | null) => void;
}

export function useChatAttachments({
  conversationId,
  isRu,
  t,
  setError,
}: UseChatAttachmentsOptions) {
  const [attachOpen, setAttachOpen] = useState(false);
  const [uploadRevision, setUploadRevision] = useState(0);
  const [uploadStatuses, setUploadStatuses] = useState<UploadStatusMap>({});
  const [uploadedAttachments, setUploadedAttachments] = useState<UploadedAttachmentEntry[]>([]);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const cancelledUploadsRef = useRef<Set<string>>(new Set());
  const uploadedAttachmentsRef = useRef<UploadedAttachmentEntry[]>([]);
  uploadedAttachmentsRef.current = uploadedAttachments;

  const hasPendingUploads = useMemo(
    () =>
      uploadingFiles ||
      uploadedAttachments.some((a) => a.status === 'uploading' || a.status === 'queued'),
    [uploadingFiles, uploadedAttachments]
  );

  useEffect(() => {
    return () => {
      for (const att of uploadedAttachmentsRef.current) {
        revokeAttachmentPreviewUrl(att.previewUrl);
      }
    };
  }, []);

  const upsertAttachmentEntry = useCallback(
    (clientId: string, patch: Partial<UploadedAttachmentEntry>) => {
      setUploadedAttachments((prev) =>
        prev.map((item) => (item.client_id === clientId ? { ...item, ...patch } : item))
      );
    },
    []
  );

  const droppedAfterCancel = useCallback(
    (clientId: string, uploadedFileId?: string | null): boolean => {
      if (!cancelledUploadsRef.current.has(clientId)) return false;
      cancelledUploadsRef.current.delete(clientId);
      if (uploadedFileId) {
        void deleteFile(uploadedFileId).catch(() => {});
      }
      return true;
    },
    []
  );

  const uploadSingleBrowserFile = useCallback(
    async (clientId: string, file: File) => {
      setUploadStatuses((prev) => ({
        ...prev,
        [clientId]: { status: 'uploading' },
      }));
      upsertAttachmentEntry(clientId, {
        status: 'uploading',
        progress: 10,
        error: undefined,
      });
      try {
        const res = await uploadFile(
          {
            file,
            name: file.name || 'attachment',
            mime_type: file.type || 'application/octet-stream',
            size: file.size,
            purpose: 'chat',
            conversation_id: conversationId,
          },
          {
            onProgress: (pct) => {
              upsertAttachmentEntry(clientId, { status: 'uploading', progress: pct });
            },
          }
        );
        if (droppedAfterCancel(clientId, res.file?.file_id)) return;
        if (res.payment_required || res.status === 402) {
          const msg = res.error || t('chat.attach_402');
          setUploadStatuses((prev) => ({
            ...prev,
            [clientId]: { status: 'error', error: t('chat.attach_402') },
          }));
          upsertAttachmentEntry(clientId, {
            status: 'error',
            progress: undefined,
            error: t('chat.attach_402'),
          });
          setError(msg);
          return;
        }
        if (res.ok && res.file) {
          setUploadStatuses((prev) => ({
            ...prev,
            [clientId]: { status: 'ready' },
          }));
          upsertAttachmentEntry(clientId, {
            file_id: res.file.file_id,
            name: res.file.filename || file.name || 'attachment',
            mime_type: res.file.mime_type || file.type || 'application/octet-stream',
            size: res.file.size_bytes ?? file.size,
            status: 'ready',
            progress: 100,
            error: undefined,
          });
        } else {
          const reason = res.error || t('chat.attach_failed');
          setUploadStatuses((prev) => ({
            ...prev,
            [clientId]: { status: 'error', error: reason },
          }));
          upsertAttachmentEntry(clientId, {
            status: 'error',
            progress: undefined,
            error: reason,
          });
          setError(reason);
        }
      } catch (err) {
        if (droppedAfterCancel(clientId, null)) return;
        const msg = err instanceof Error ? err.message : String(err);
        setUploadStatuses((prev) => ({
          ...prev,
          [clientId]: { status: 'error', error: msg },
        }));
        upsertAttachmentEntry(clientId, {
          status: 'error',
          progress: undefined,
          error: msg,
        });
        setError(msg);
      }
    },
    [conversationId, droppedAfterCancel, setError, t, upsertAttachmentEntry]
  );

  const uploadSingleBase64Attachment = useCallback(
    async (file: PendingUploadFileParam) => {
      setUploadStatuses((prev) => ({
        ...prev,
        [file.client_id]: { status: 'uploading' },
      }));
      upsertAttachmentEntry(file.client_id, {
        status: 'uploading',
        progress: 10,
        error: undefined,
      });
      try {
        const res = await uploadFile(
          {
            name: file.name,
            mime_type: file.mime_type,
            size: file.size,
            data_base64: file.data_base64,
            purpose: 'chat',
            conversation_id: conversationId,
          },
          {
            onProgress: (pct) => {
              upsertAttachmentEntry(file.client_id, { status: 'uploading', progress: pct });
            },
          }
        );
        if (droppedAfterCancel(file.client_id, res.file?.file_id)) return;
        if (res.payment_required || res.status === 402) {
          const msg = res.error || t('chat.attach_402');
          setUploadStatuses((prev) => ({
            ...prev,
            [file.client_id]: { status: 'error', error: t('chat.attach_402') },
          }));
          upsertAttachmentEntry(file.client_id, {
            status: 'error',
            progress: undefined,
            error: t('chat.attach_402'),
          });
          setError(msg);
          return;
        }
        if (res.ok && res.file) {
          setUploadStatuses((prev) => ({
            ...prev,
            [file.client_id]: { status: 'ready' },
          }));
          upsertAttachmentEntry(file.client_id, {
            file_id: res.file.file_id,
            name: res.file.filename || file.name,
            mime_type: res.file.mime_type || file.mime_type,
            size: res.file.size_bytes ?? file.size,
            status: 'ready',
            progress: 100,
            error: undefined,
          });
        } else {
          const reason = res.error || t('chat.attach_failed');
          setUploadStatuses((prev) => ({
            ...prev,
            [file.client_id]: { status: 'error', error: reason },
          }));
          upsertAttachmentEntry(file.client_id, {
            status: 'error',
            progress: undefined,
            error: reason,
          });
          setError(reason);
        }
      } catch (err) {
        if (droppedAfterCancel(file.client_id, null)) return;
        const msg = err instanceof Error ? err.message : String(err);
        setUploadStatuses((prev) => ({
          ...prev,
          [file.client_id]: { status: 'error', error: msg },
        }));
        upsertAttachmentEntry(file.client_id, {
          status: 'error',
          progress: undefined,
          error: msg,
        });
        setError(msg);
      }
    },
    [conversationId, droppedAfterCancel, setError, t, upsertAttachmentEntry]
  );

  const uploadSingleLocalPath = useCallback(
    async (clientId: string, filePath: string) => {
      setUploadStatuses((prev) => ({
        ...prev,
        [clientId]: { status: 'uploading' },
      }));
      upsertAttachmentEntry(clientId, {
        status: 'uploading',
        progress: 20,
        error: undefined,
      });
      try {
        const res = await invokeCommand<ChatFileUploadResult>('chat_upload_local_file', {
          path: filePath,
        });
        const uploaded = res.ok && Array.isArray(res.items) ? res.items[0] : undefined;
        if (droppedAfterCancel(clientId, uploaded?.file_id)) return;
        if (res.payment_required || res.status === 402) {
          const msg = res.error || t('chat.attach_402');
          setUploadStatuses((prev) => ({
            ...prev,
            [clientId]: { status: 'error', error: t('chat.attach_402') },
          }));
          upsertAttachmentEntry(clientId, {
            status: 'error',
            progress: undefined,
            error: t('chat.attach_402'),
          });
          setError(msg);
          return;
        }
        if (uploaded) {
          setUploadStatuses((prev) => ({
            ...prev,
            [clientId]: { status: 'ready' },
          }));
          upsertAttachmentEntry(clientId, {
            file_id: uploaded.file_id,
            name: uploaded.name || filePath.split(/[/\\]/).pop() || 'file',
            mime_type: uploaded.mime_type,
            size: uploaded.size,
            status: 'ready',
            progress: 100,
            error: undefined,
          });
        } else {
          const reason =
            res.error ||
            res.rejected?.[0]?.reason ||
            res.rejected?.[0]?.message ||
            t('chat.attach_failed');
          setUploadStatuses((prev) => ({
            ...prev,
            [clientId]: { status: 'error', error: reason },
          }));
          upsertAttachmentEntry(clientId, {
            status: 'error',
            progress: undefined,
            error: reason,
          });
          setError(reason);
        }
      } catch (err) {
        if (droppedAfterCancel(clientId, null)) return;
        const msg = err instanceof Error ? err.message : String(err);
        setUploadStatuses((prev) => ({
          ...prev,
          [clientId]: { status: 'error', error: msg },
        }));
        upsertAttachmentEntry(clientId, {
          status: 'error',
          progress: undefined,
          error: msg,
        });
        setError(msg);
      }
    },
    [droppedAfterCancel, setError, t, upsertAttachmentEntry]
  );

  const handleFileUploadAction = useCallback(
    async (action: UIAction) => {
      const rawFiles = Array.isArray(action.params?.files)
        ? (action.params.files as PendingUploadFileParam[])
        : [];
      if (rawFiles.length === 0) return;

      if (rawFiles.length > 10) {
        setError(t('chat.attach_limit_10'));
      }
      const batch = rawFiles.slice(0, 10);
      const remainingSlots = Math.max(0, 20 - uploadedAttachmentsRef.current.length);
      if (remainingSlots === 0) {
        setError(t('chat.attach_limit_20'));
        return;
      }
      const acceptedBatch = batch.slice(0, remainingSlots);
      if (batch.length > remainingSlots) {
        setError(t('chat.attach_limit_20'));
      }

      const optimistic: UploadedAttachmentEntry[] = acceptedBatch.map((file) => ({
        client_id: file.client_id,
        file_id: '',
        name: file.name,
        mime_type: file.mime_type,
        size: file.size,
        status: 'queued',
        progress: 5,
        dataBase64: file.data_base64,
      }));
      setUploadedAttachments((prev) => [...prev, ...optimistic].slice(0, 20));
      setUploadingFiles(true);
      try {
        for (const file of acceptedBatch) {
          if (cancelledUploadsRef.current.has(file.client_id)) {
            cancelledUploadsRef.current.delete(file.client_id);
            continue;
          }
          await uploadSingleBase64Attachment(file);
        }
      } finally {
        setUploadingFiles(false);
      }
    },
    [setError, t, uploadSingleBase64Attachment]
  );

  const handleRemoveUploadedAttachment = useCallback((idOrFileId: string) => {
    setUploadedAttachments((prev) => {
      const next: UploadedAttachmentEntry[] = [];
      for (const item of prev) {
        if (item.client_id !== idOrFileId && item.file_id !== idOrFileId) {
          next.push(item);
          continue;
        }
        if (item.status === 'uploading' || item.status === 'queued') {
          cancelledUploadsRef.current.add(item.client_id);
        } else if (item.file_id) {
          void deleteFile(item.file_id).catch(() => {});
        }
        revokeAttachmentPreviewUrl(item.previewUrl);
      }
      return next;
    });
  }, []);

  const handleRetryUploadedAttachment = useCallback(
    (idOrClientId: string) => {
      const target = uploadedAttachmentsRef.current.find(
        (item) => item.client_id === idOrClientId || item.file_id === idOrClientId
      );
      if (!target) return;
      cancelledUploadsRef.current.delete(target.client_id);
      setUploadingFiles(true);
      const task = target.file
        ? uploadSingleBrowserFile(target.client_id, target.file)
        : target.dataBase64
          ? uploadSingleBase64Attachment({
              client_id: target.client_id,
              name: target.name,
              size: target.size ?? 0,
              mime_type: target.mime_type,
              data_base64: target.dataBase64,
            })
          : target.localPath
            ? uploadSingleLocalPath(target.client_id, target.localPath)
            : Promise.resolve();
      void task.finally(() => setUploadingFiles(false));
    },
    [uploadSingleBase64Attachment, uploadSingleBrowserFile, uploadSingleLocalPath]
  );

  const handleUploadBrowserFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;
      if (files.length > 10) {
        setError(t('chat.attach_limit_10'));
      }
      const remainingSlots = Math.max(0, 20 - uploadedAttachmentsRef.current.length);
      if (remainingSlots === 0) {
        setError(t('chat.attach_limit_20'));
        return;
      }

      const accepted: Array<{ clientId: string; file: File; previewUrl?: string }> = [];
      const rejectedNames: string[] = [];
      for (const f of files.slice(0, Math.min(10, remainingSlots))) {
        if (f.size > MAX_UNIFIED_FILE_UPLOAD_BYTES) {
          rejectedNames.push(f.name || 'file');
          continue;
        }
        accepted.push({
          clientId: `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          file: f,
          previewUrl: createAttachmentPreviewUrl(f),
        });
      }
      if (rejectedNames.length > 0) {
        setError(
          isRu
            ? `Файл превышает лимит 100 МБ: ${rejectedNames.join(', ')}`
            : `File exceeds 100 MB limit: ${rejectedNames.join(', ')}`
        );
      }
      if (accepted.length === 0) return;

      const optimisticEntries: UploadedAttachmentEntry[] = accepted.map(
        ({ clientId, file, previewUrl }) => ({
          client_id: clientId,
          file_id: '',
          name: file.name || 'attachment',
          mime_type: file.type || 'application/octet-stream',
          size: file.size,
          status: 'queued',
          progress: 5,
          previewUrl,
          file,
        })
      );
      setUploadedAttachments((prev) => [...prev, ...optimisticEntries].slice(0, 20));
      setUploadingFiles(true);
      try {
        for (const item of accepted) {
          if (cancelledUploadsRef.current.has(item.clientId)) {
            cancelledUploadsRef.current.delete(item.clientId);
            continue;
          }
          await uploadSingleBrowserFile(item.clientId, item.file);
        }
      } finally {
        setUploadingFiles(false);
      }
    },
    [isRu, setError, t, uploadSingleBrowserFile]
  );

  const handleUploadLocalPaths = useCallback(
    async (paths: string[]) => {
      const cleanPaths = paths.map((p) => p.trim()).filter(Boolean);
      if (cleanPaths.length === 0) return;
      if (cleanPaths.length > 10) {
        setError(t('chat.attach_limit_10'));
      }
      const remainingSlots = Math.max(0, 20 - uploadedAttachmentsRef.current.length);
      if (remainingSlots === 0) {
        setError(t('chat.attach_limit_20'));
        return;
      }
      const batch = cleanPaths.slice(0, Math.min(10, remainingSlots)).map((filePath) => ({
        clientId: `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        filePath,
        name: filePath.split(/[/\\]/).pop() || 'file',
      }));
      const optimisticEntries: UploadedAttachmentEntry[] = batch.map(
        ({ clientId, filePath, name }) => ({
          client_id: clientId,
          file_id: '',
          name,
          status: 'queued',
          progress: 5,
          localPath: filePath,
        })
      );
      setUploadedAttachments((prev) => [...prev, ...optimisticEntries].slice(0, 20));
      setUploadingFiles(true);
      try {
        for (const item of batch) {
          if (cancelledUploadsRef.current.has(item.clientId)) {
            cancelledUploadsRef.current.delete(item.clientId);
            continue;
          }
          await uploadSingleLocalPath(item.clientId, item.filePath);
        }
      } finally {
        setUploadingFiles(false);
      }
    },
    [setError, t, uploadSingleLocalPath]
  );

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let disposed = false;
    let unlistenDrop: (() => void) | null = null;
    void import('@tauri-apps/api/webview')
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          if (disposed) return;
          const payload = event.payload;
          if (payload.type === 'enter' || payload.type === 'over') {
            setDragOver(true);
          } else if (payload.type === 'leave') {
            setDragOver(false);
          } else if (payload.type === 'drop') {
            setDragOver(false);
            if (Array.isArray(payload.paths) && payload.paths.length > 0) {
              void handleUploadLocalPaths(payload.paths);
            }
          }
        })
      )
      .then((unlisten) => {
        if (disposed) unlisten();
        else unlistenDrop = unlisten;
      })
      .catch(() => {
        // Fallback to HTML5 drop events when native drag-drop API is unavailable
      });

    return () => {
      disposed = true;
      unlistenDrop?.();
    };
  }, [handleUploadLocalPaths]);

  return {
    attachOpen,
    setAttachOpen,
    uploadRevision,
    setUploadRevision,
    uploadStatuses,
    setUploadStatuses,
    uploadedAttachments,
    setUploadedAttachments,
    uploadingFiles,
    hasPendingUploads,
    dragOver,
    setDragOver,
    handleFileUploadAction,
    handleRemoveUploadedAttachment,
    handleRetryUploadedAttachment,
    handleUploadBrowserFiles,
  };
}
