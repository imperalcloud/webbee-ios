import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  FileText,
  FolderOpen,
  Loader2,
  RefreshCw,
  Share2,
  Trash2,
  Upload,
} from 'lucide-react';
import { Button } from '@imperal/ui-kit/controls';
import { MobileSheet } from '../features/mobile/MobileSheet';
import {
  deleteFile,
  fetchFileContent,
  fetchProjectSourceFileContent,
  listFiles,
  listProjectSourceFiles,
  listProjectSources,
  uploadFile,
  type ProjectSourceFileEntry,
  type ProjectSourceInfo,
} from '../lib/files';
import {
  formatAccessRoleLabel,
  hasCapability,
  isSharedInResource,
  resolveCrossAccountOwnerId,
  resolveResourceAccess,
} from '../lib/access';
import { isPreviewRuntime } from '../lib/ui-helpers';
import { localStore } from '../lib/localStore';
import type { ChatProject, FileRef } from '../types';

export interface MobileProjectFilesSheetProps {
  open: boolean;
  project: ChatProject | null;
  isRu: boolean;
  onClose: () => void;
  onShareFile?: (file: FileRef) => void;
}

const PREVIEW_FILES: FileRef[] = [
  {
    file_id: 'file_preview_1',
    filename: 'architecture-v2.md',
    mime_type: 'text/markdown',
    size_bytes: 18420,
    status: 'ready',
    project_id: 'proj_preview',
    owner_label: 'Alice',
    access: {
      kind: 'shared_in',
      owner_id: 'imp_u_alice',
      owner_label: 'Alice',
      right: 'work',
      role: 'editor',
      share_id: 'shr_f_1',
      via: 'project',
      capabilities: ['read', 'write', 'run', 'steer', 'poke'],
    },
  },
];

function formatFileBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

export const MobileProjectFilesSheet: React.FC<MobileProjectFilesSheetProps> = ({
  open,
  project,
  isRu,
  onClose,
  onShareFile,
}) => {
  const [files, setFiles] = useState<FileRef[]>([]);
  const [sources, setSources] = useState<ProjectSourceInfo[]>([]);
  const [sourceFiles, setSourceFiles] = useState<ProjectSourceFileEntry[]>([]);
  const [activeSourceId, setActiveSourceId] = useState<string>('imperal');
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [openingKey, setOpeningKey] = useState<string | null>(null);
  const [previewDoc, setPreviewDoc] = useState<{ name: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const ownerId = resolveCrossAccountOwnerId(project);
  const projAccess = resolveResourceAccess(project);
  const canUpload = Boolean(project) && hasCapability(project, 'write');

  const load = useCallback(async () => {
    if (!project?.id) return;
    if (isPreviewRuntime()) {
      setFiles(PREVIEW_FILES);
      setSources([{ id: 'imperal', name: 'Imperal Storage', kind: 'imperal', status: 'ok' }]);
      setSourceFiles([]);
      setError(null);
      return;
    }
    const cacheScope = { projectId: project.id, ownerId: ownerId ?? null };
    const cachedFiles = await localStore.getEntityCache<FileRef>('files_meta', cacheScope);
    if (cachedFiles.length > 0) {
      setFiles((prev) => (prev.length > 0 ? prev : cachedFiles));
    }
    setLoading(cachedFiles.length === 0);
    setError(null);
    try {
      const [filesRes, sourcesRes] = await Promise.all([
        listFiles({ projectId: project.id, ownerId: ownerId ?? undefined, limit: 100 }),
        listProjectSources(project.id, { ownerId: ownerId ?? undefined }),
      ]);
      if (filesRes.ok) {
        setFiles(filesRes.files);
        void localStore.replaceEntityCache('files_meta', filesRes.files, cacheScope);
      } else if (filesRes.status !== 404) {
        setError(filesRes.error || (isRu ? 'Не удалось загрузить файлы' : 'Failed to load files'));
      }
      if (sourcesRes.ok) {
        setSources(sourcesRes.sources);
        const preferred =
          sourcesRes.sources.find((s) => s.id === activeSourceId)?.id ||
          sourcesRes.sources.find((s) => s.id === 'imperal')?.id ||
          sourcesRes.sources[0]?.id ||
          'imperal';
        setActiveSourceId(preferred);
        const sfRes = await listProjectSourceFiles(project.id, preferred, '', {
          ownerId: ownerId ?? undefined,
        });
        setSourceFiles(sfRes.ok ? sfRes.entries : []);
      } else {
        setSources([]);
        setSourceFiles([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [project?.id, ownerId, activeSourceId, isRu]);

  useEffect(() => {
    if (open && project?.id) {
      setPreviewDoc(null);
      void load();
    }
  }, [open, project?.id, load]);

  const handleOpenBusFile = async (file: FileRef) => {
    setOpeningKey(`bus:${file.file_id}`);
    setError(null);
    try {
      const fileOwnerId = resolveCrossAccountOwnerId(file) || ownerId || undefined;
      if (isPreviewRuntime()) {
        setPreviewDoc({ name: file.filename, text: `# ${file.filename}\n\nPreview content.` });
        return;
      }
      const res = await fetchFileContent(file.file_id, { ownerId: fileOwnerId });
      if (!res.ok || !res.blob) {
        setError(res.error || (isRu ? 'Не удалось открыть файл' : 'Could not open file'));
        return;
      }
      const contentType = res.contentType || file.mime_type || '';
      if (
        contentType.startsWith('text/') ||
        contentType.includes('json') ||
        contentType.includes('markdown') ||
        /\.(md|txt|json|yml|yaml|ts|tsx|js|py|rs|swift)$/i.test(file.filename)
      ) {
        const text = await res.blob.text();
        setPreviewDoc({ name: res.filename || file.filename, text: text.slice(0, 60_000) });
      } else {
        const url = URL.createObjectURL(res.blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = res.filename || file.filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5_000);
      }
    } finally {
      setOpeningKey(null);
    }
  };

  const handleOpenSourceFile = async (entry: ProjectSourceFileEntry) => {
    if (!project?.id || entry.kind === 'dir') return;
    setOpeningKey(`src:${entry.path}`);
    setError(null);
    try {
      const res = await fetchProjectSourceFileContent(project.id, activeSourceId, entry.path, {
        ownerId: ownerId ?? undefined,
      });
      if (!res.ok || !res.blob) {
        setError(res.error || (isRu ? 'Не удалось прочитать файл' : 'Could not read file'));
        return;
      }
      const contentType = res.contentType || entry.mime_type || '';
      if (
        contentType.startsWith('text/') ||
        contentType.includes('json') ||
        contentType.includes('markdown') ||
        /\.(md|txt|json|yml|yaml|ts|tsx|js|py|rs|swift|css|html|xml|csv|toml)$/i.test(entry.name || entry.path)
      ) {
        const text = await res.blob.text();
        setPreviewDoc({ name: entry.name || entry.path, text: text.slice(0, 60_000) });
      } else {
        const url = URL.createObjectURL(res.blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = res.filename || entry.name || entry.path;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5_000);
      }
    } finally {
      setOpeningKey(null);
    }
  };

  const handleUploadPicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked || !project?.id || !canUpload) return;
    setUploading(true);
    setError(null);
    try {
      const res = await uploadFile({
        file: picked,
        name: picked.name,
        mime_type: picked.type || 'application/octet-stream',
        size: picked.size,
        project_id: project.id,
        owner_id: ownerId ?? undefined,
      });
      if (!res.ok) {
        setError(res.error || (isRu ? 'Ошибка загрузки файла' : 'Failed to upload file'));
        return;
      }
      await load();
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteBusFile = async (file: FileRef) => {
    if (!hasCapability(file, 'delete')) return;
    setOpeningKey(`del:${file.file_id}`);
    setError(null);
    try {
      const fileOwnerId = resolveCrossAccountOwnerId(file) || ownerId || undefined;
      const res = await deleteFile(file.file_id, { ownerId: fileOwnerId });
      if (!res.ok) {
        setError(res.error || (isRu ? 'Не удалось удалить файл' : 'Failed to delete file'));
        return;
      }
      setFiles((prev) => prev.filter((f) => f.file_id !== file.file_id));
    } finally {
      setOpeningKey(null);
    }
  };

  const sharedBadge =
    project && isSharedInResource(project)
      ? `${isRu ? 'Общий' : 'Shared'} · ${projAccess.owner_label || projAccess.owner_id} · ${formatAccessRoleLabel(projAccess.right, isRu)}`
      : undefined;

  return (
    <MobileSheet
      open={open}
      onClose={onClose}
      title={project ? `${isRu ? 'Файлы' : 'Files'} · ${project.name}` : isRu ? 'Файлы проекта' : 'Project files'}
      subtitle={sharedBadge}
      testId="mobile-project-files-sheet"
    >
      <div className="p-3 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            {canUpload && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  onChange={(e) => void handleUploadPicked(e)}
                />
                <Button
                  size="xs"
                  variant="primary"
                  disabled={uploading}
                  data-testid="project-files-upload-btn"
                  onClick={() => fileInputRef.current?.click()}
                >
                  {uploading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  <span>{isRu ? 'Загрузить' : 'Upload'}</span>
                </Button>
              </>
            )}
            {sources.length > 1 && (
              <select
                value={activeSourceId}
                onChange={(e) => setActiveSourceId(e.target.value)}
                className="text-xs px-2 py-1 surface text-body imp-cowork-icon-box"
              >
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          <Button size="xs" variant="ghost" disabled={loading} onClick={() => void load()}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>

        {error && (
          <div className="notice notice-danger p-2.5 text-xs text-danger" role="alert">
            {error}
          </div>
        )}

        {previewDoc && (
          <div className="surface p-3 flex flex-col gap-2 imp-cowork-card">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-body truncate">{previewDoc.name}</span>
              <Button size="xs" variant="ghost" onClick={() => setPreviewDoc(null)}>
                {isRu ? 'Скрыть' : 'Close'}
              </Button>
            </div>
            <pre className="font-mono text-body whitespace-pre-wrap break-words max-h-64 overflow-y-auto p-2.5 imp-cowork-preview-box">
              {previewDoc.text}
            </pre>
          </div>
        )}

        {loading && files.length === 0 && sourceFiles.length === 0 ? (
          <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{isRu ? 'Загружаем файлы…' : 'Loading files…'}</span>
          </div>
        ) : files.length === 0 && sourceFiles.length === 0 ? (
          <div className="py-10 flex flex-col items-center justify-center gap-2 text-xs text-muted">
            <FolderOpen className="h-7 w-7 opacity-40" />
            <span>{isRu ? 'В проекте пока нет файлов' : 'No files in this project yet'}</span>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {files.map((file) => {
              const fileShared = isSharedInResource(file);
              const fileAccess = resolveResourceAccess(file);
              const canShareFile = Boolean(onShareFile) && hasCapability(file, 'manage_shares');
              const canDeleteFile = hasCapability(file, 'delete');
              const isBusy = openingKey === `bus:${file.file_id}` || openingKey === `del:${file.file_id}`;
              return (
                <div
                  key={file.file_id}
                  data-testid={`project-file-row-${file.file_id}`}
                  className="surface p-2.5 flex items-center justify-between gap-2 imp-cowork-card"
                >
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleOpenBusFile(file)}
                    className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                  >
                    <FileText className="h-4 w-4 text-primary shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-body truncate">{file.filename}</div>
                      <div className="text-muted flex items-center gap-1.5 flex-wrap imp-cowork-meta">
                        <span>{formatFileBytes(file.size_bytes)}</span>
                        {fileShared && (
                          <span>
                            · {fileAccess.owner_label || file.owner_label || fileAccess.owner_id} ·{' '}
                            {formatAccessRoleLabel(fileAccess.right, isRu)}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={isBusy}
                      onClick={() => void handleOpenBusFile(file)}
                    >
                      <Download className="h-3.5 w-3.5" />
                    </Button>
                    {canShareFile && (
                      <Button
                        size="xs"
                        variant="ghost"
                        data-testid={`project-file-share-${file.file_id}`}
                        onClick={() => onShareFile?.(file)}
                      >
                        <Share2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    {canDeleteFile && (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={isBusy}
                        data-testid={`project-file-delete-${file.file_id}`}
                        onClick={() => void handleDeleteBusFile(file)}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-danger" />
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}

            {sourceFiles.length > 0 && (
              <>
                <div className="pt-1 font-semibold uppercase tracking-wider text-muted imp-cowork-meta">
                  {isRu ? 'Хранилище источника' : 'Source files'}
                </div>
                {sourceFiles.map((entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    disabled={entry.kind === 'dir' || openingKey === `src:${entry.path}`}
                    onClick={() => void handleOpenSourceFile(entry)}
                    className="surface p-2.5 flex items-center justify-between gap-2 text-left transition-colors imp-cowork-card imp-cowork-card--interactive"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="h-4 w-4 text-muted shrink-0" />
                      <span className="text-xs text-body truncate">{entry.path || entry.name}</span>
                    </div>
                    {typeof entry.size_bytes === 'number' && (
                      <span className="text-muted shrink-0 imp-cowork-meta">
                        {formatFileBytes(entry.size_bytes)}
                      </span>
                    )}
                  </button>
                ))}
              </>
            )}
          </div>
        )}
      </div>
    </MobileSheet>
  );
};
