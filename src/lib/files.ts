// Unified File Bus v1 client for Imperal Cloud (Desktop, iOS, Watch & Web)
//
// Canonical Gateway API (`/v1/files`):
//   - POST   /v1/files                 (multipart/form-data upload -> canonical FileRef)
//   - GET    /v1/files/{file_id}       (metadata -> FileRef)
//   - GET    /v1/files/{file_id}/content (authorized download / preview bytes)
//   - POST   /v1/files/{file_id}/signed-url (short-lived share / extension handoff URL)
//   - DELETE /v1/files/{file_id}       (delete file)
//
// Feature-detects `/v1/files` and falls back gracefully to `/v1/extensions/file-reader/call`
// (`receive_files`) when talking to a gateway build where `/v1/files` is not mounted yet (404/405/501).

import { api, DEFAULT_GATEWAY_URL } from './api';
import { normalizeResourceAccess } from './access';
import { applyBrowserAuthHeader, gatewayFetch, invokeCommand, isTauriEnvironment } from './bridge';
import type { ChatAttachmentRef, ChatFileUploadResult, FileRef, ResourceAccess } from '../types';

export const MAX_UNIFIED_FILE_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB on /v1/files
export const MAX_LEGACY_FILE_READER_BYTES = 29 * 1024 * 1024; // 29 MB legacy file-reader limit

export interface UnifiedFileUploadInput {
  file?: Blob | File;
  name: string;
  mime_type?: string;
  size?: number;
  data_base64?: string;
  purpose?: string;
  conversation_id?: string;
  project_id?: string;
  owner_id?: string;
  user_id?: string;
}

export interface FileQueryOptions {
  baseUrl?: string;
  token?: string | null;
  ownerId?: string | null;
}

export interface UnifiedFileListOptions extends FileQueryOptions {
  projectId?: string | null;
  conversationId?: string | null;
  limit?: number;
}

export interface UnifiedFileListResult {
  ok: boolean;
  status: number;
  files: FileRef[];
  unsupported?: boolean;
  error?: string;
}

export interface ProjectSourceInfo {
  id: string;
  name: string;
  kind: string;
  status?: string;
  readonly?: boolean;
  owner_id?: string | null;
  access?: ResourceAccess | null;
}

export interface ProjectSourceFileEntry {
  path: string;
  name: string;
  kind: 'file' | 'dir';
  size_bytes?: number;
  mime_type?: string;
  updated_at?: string | null;
  file_id?: string | null;
  owner_id?: string | null;
  owner_label?: string | null;
  access?: ResourceAccess | null;
}

export interface UnifiedFileUploadOptions {
  baseUrl?: string;
  token?: string | null;
  preferLegacy?: boolean;
  forceProbe?: boolean;
  onProgress?: (percent: number) => void;
}

/**
 * Creates a safe local preview URL for image attachments immediately upon selection.
 */
export function createAttachmentPreviewUrl(file: Blob | File | null | undefined): string | undefined {
  if (!file || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return undefined;
  }
  const mime = (file.type || '').toLowerCase();
  if (!mime.startsWith('image/')) return undefined;
  try {
    return URL.createObjectURL(file);
  } catch {
    return undefined;
  }
}

export function revokeAttachmentPreviewUrl(url?: string | null): void {
  if (!url || !url.startsWith('blob:')) return;
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // ignore cleanup errors
  }
}

export interface UnifiedFileUploadOutcome {
  ok: boolean;
  status: number;
  via: 'files_v1' | 'file_reader_fallback';
  file?: FileRef;
  payment_required?: boolean;
  error?: string;
}

export interface UnifiedFileSignedUrlResult {
  ok: boolean;
  status: number;
  url?: string;
  expires_at?: string | number | null;
  unsupported?: boolean;
  error?: string;
}

export interface UnifiedFileContentResult {
  ok: boolean;
  status: number;
  blob?: Blob;
  bytes?: Uint8Array;
  contentType?: string;
  filename?: string;
  unsupported?: boolean;
  error?: string;
}

export interface UnifiedFileDeleteResult {
  ok: boolean;
  status: number;
  file_id: string;
  unsupported?: boolean;
  error?: string;
}

type FilesV1SupportState = 'unknown' | 'supported' | 'unsupported';
const filesV1SupportByOrigin = new Map<string, FilesV1SupportState>();

export function resetFilesV1FeatureCache(): void {
  filesV1SupportByOrigin.clear();
}

function resolveBaseUrl(override?: string): string {
  const raw = (override || api.getBaseUrl() || DEFAULT_GATEWAY_URL).trim();
  return raw.replace(/\/+$/, '');
}

function resolveToken(override?: string | null): string | null {
  if (override !== undefined) return override;
  return api.getToken();
}

function authHeaders(token: string | null, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  applyBrowserAuthHeader(headers, token);
  return headers;
}

export function isUnsupportedRouteStatus(status: number): boolean {
  return status === 404 || status === 405 || status === 501;
}

function base64ToUint8Array(b64: string): Uint8Array {
  const clean = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64;
  const bin = atob(clean.trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export async function blobToBase64String(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asNonEmptyString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function asFiniteNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/**
 * Normalizes any `/v1/files` or legacy `file-reader` payload into canonical `FileRef`.
 */
export function normalizeFileRef(
  raw: unknown,
  fallback?: { filename?: string; mime_type?: string; size_bytes?: number }
): FileRef | null {
  const root = asRecord(raw);
  const obj = asRecord(root.file ?? root.data ?? root);
  const fileId =
    asNonEmptyString(obj.file_id) ??
    asNonEmptyString(obj.id) ??
    asNonEmptyString(root.file_id) ??
    asNonEmptyString(root.id);
  if (!fileId) return null;

  const filename =
    asNonEmptyString(obj.filename) ??
    asNonEmptyString(obj.name) ??
    asNonEmptyString(fallback?.filename) ??
    'file';
  const mimeType =
    asNonEmptyString(obj.mime_type) ??
    asNonEmptyString(obj.content_type) ??
    asNonEmptyString(fallback?.mime_type) ??
    'application/octet-stream';
  const sizeBytes =
    asFiniteNumber(obj.size_bytes) ??
    asFiniteNumber(obj.size) ??
    asFiniteNumber(fallback?.size_bytes) ??
    0;
  const documentId =
    asNonEmptyString(obj.document_id) ??
    asNonEmptyString(obj.doc_id) ??
    null;
  const sha256 = asNonEmptyString(obj.sha256) ?? null;
  const status = asNonEmptyString(obj.status) ?? 'ready';
  const access = normalizeResourceAccess(obj.access ?? root.access);
  const ownerId = asNonEmptyString(obj.owner_id) ?? access?.owner_id ?? null;
  const ownerLabel = asNonEmptyString(obj.owner_label) ?? access?.owner_label ?? null;

  const projectId = asNonEmptyString(obj.project_id);
  const conversationId = asNonEmptyString(obj.conversation_id);
  const createdAt = asNonEmptyString(obj.created_at);
  return {
    file_id: fileId,
    document_id: documentId,
    filename,
    mime_type: mimeType,
    size_bytes: sizeBytes,
    sha256,
    status,
    ...(projectId ? { project_id: projectId } : {}),
    ...(conversationId ? { conversation_id: conversationId } : {}),
    ...(ownerId ? { owner_id: ownerId } : {}),
    ...(ownerLabel ? { owner_label: ownerLabel } : {}),
    ...(createdAt ? { created_at: createdAt } : {}),
    ...(access ? { access } : {}),
    name: filename,
    size: sizeBytes,
  };
}

/**
 * Converts a canonical `FileRef` into the attachment object sent to `/v1/chat/send`
 * and extension tool calls (preserving both canonical `FileRef` fields and legacy `name`/`size`).
 */
export function toChatAttachmentRef(ref: FileRef): ChatAttachmentRef {
  return {
    file_id: ref.file_id,
    ...(ref.document_id ? { document_id: ref.document_id } : {}),
    name: ref.filename,
    filename: ref.filename,
    mime_type: ref.mime_type,
    size: ref.size_bytes,
    size_bytes: ref.size_bytes,
    ...(ref.sha256 ? { sha256: ref.sha256 } : {}),
    status: ref.status,
  };
}

/**
 * Extracts a clean error string from a gateway JSON error body.
 */
function extractGatewayError(payload: Record<string, unknown>, status: number): string {
  const detail = payload.detail;
  if (typeof detail === 'string' && detail.trim()) return detail.trim();
  if (detail && typeof detail === 'object') {
    const dObj = detail as Record<string, unknown>;
    const msg = asNonEmptyString(dObj.message) ?? asNonEmptyString(dObj.error);
    if (msg) return msg;
  }
  return (
    asNonEmptyString(payload.error) ??
    asNonEmptyString(payload.message) ??
    asNonEmptyString(payload.summary) ??
    `Gateway HTTP ${status}`
  );
}

/**
 * Parses Content-Disposition filename when downloading `/v1/files/{file_id}/content`.
 */
function extractFilenameFromHeader(header: string | null): string | undefined {
  if (!header) return undefined;
  const utf8Match = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      return utf8Match[1].trim();
    }
  }
  const plainMatch = /filename\s*=\s*"?([^";]+)"?/i.exec(header);
  return plainMatch?.[1]?.trim() || undefined;
}

/**
 * Uploads any file type (PDF, DOC, ZIP, audio, photo, video, code, etc.) via
 * `POST /v1/files` (multipart/form-data), returning canonical `FileRef`.
 * Automatically falls back to legacy `file-reader` (`receive_files`) if `/v1/files`
 * returns 404/405/501 on a gateway build that hasn't mounted the Unified File Bus yet.
 */
export async function uploadFile(
  input: UnifiedFileUploadInput,
  options: UnifiedFileUploadOptions = {}
): Promise<UnifiedFileUploadOutcome> {
  const baseUrl = resolveBaseUrl(options.baseUrl);
  const token = resolveToken(options.token);
  const mime = (input.mime_type || input.file?.type || '').trim() || 'application/octet-stream';
  const name = (input.name || (input.file instanceof File ? input.file.name : '') || 'file').trim();
  const resolvedSize = input.size ?? input.file?.size ?? 0;

  if (resolvedSize > MAX_UNIFIED_FILE_UPLOAD_BYTES) {
    return {
      ok: false,
      status: 413,
      via: 'files_v1',
      error: 'File exceeds 100 MB upload limit',
    };
  }

  const cachedState = options.forceProbe
    ? 'unknown'
    : (filesV1SupportByOrigin.get(baseUrl) ?? 'unknown');

  const tryFilesV1 = !options.preferLegacy && cachedState !== 'unsupported';

  if (tryFilesV1) {
    try {
      const blob =
        input.file ??
        (input.data_base64
          ? new Blob([base64ToUint8Array(input.data_base64) as BlobPart], { type: mime })
          : null);

      if (blob) {
        options.onProgress?.(25);
        const form = new FormData();
        form.append('file', blob, name);
        form.append('filename', name);
        form.append('mime_type', mime);
        if (input.purpose) form.append('purpose', input.purpose);
        if (input.conversation_id) form.append('conversation_id', input.conversation_id);
        if (input.project_id) form.append('project_id', input.project_id);
        if (input.owner_id) form.append('owner_id', input.owner_id);

        const uploadQuery = new URLSearchParams();
        if (input.owner_id && input.owner_id.trim()) {
          uploadQuery.set('owner_id', input.owner_id.trim());
        }
        const uploadQs = uploadQuery.toString() ? `?${uploadQuery.toString()}` : '';
        const resp = await gatewayFetch(`${baseUrl}/v1/files${uploadQs}`, {
          method: 'POST',
          headers: authHeaders(token, { Accept: 'application/json' }),
          body: form,
        });
        options.onProgress?.(85);

        if (isUnsupportedRouteStatus(resp.status)) {
          filesV1SupportByOrigin.set(baseUrl, 'unsupported');
        } else {
          filesV1SupportByOrigin.set(baseUrl, 'supported');
          const payload = asRecord(await resp.json().catch(() => ({})));
          if (resp.status === 402) {
            return {
              ok: false,
              status: 402,
              via: 'files_v1',
              payment_required: true,
              error: extractGatewayError(payload, 402),
            };
          }
          if (!resp.ok) {
            return {
              ok: false,
              status: resp.status,
              via: 'files_v1',
              error: extractGatewayError(payload, resp.status),
            };
          }
          const normalized = normalizeFileRef(payload, {
            filename: name,
            mime_type: mime,
            size_bytes: resolvedSize || blob.size,
          });
          if (normalized) {
            return {
              ok: true,
              status: resp.status,
              via: 'files_v1',
              file: normalized,
            };
          }
          return {
            ok: false,
            status: resp.status,
            via: 'files_v1',
            error: 'Gateway /v1/files response missing file_id',
          };
        }
      }
    } catch (err) {
      // Network/CORS failure on /v1/files: fall through to legacy upload so attachments keep working
      console.warn('[files] POST /v1/files failed, falling back to legacy file-reader:', err);
    }
  }

  // Soft fallback to legacy file-reader (`receive_files`) until gateway `/v1/files` is live
  const dataBase64 =
    input.data_base64 ?? (input.file ? await blobToBase64String(input.file) : '');
  const fallbackSize = resolvedSize || input.file?.size || 0;
  if (!dataBase64) {
    return {
      ok: false,
      status: 400,
      via: 'file_reader_fallback',
      error: 'Missing file payload for upload',
    };
  }
  if (fallbackSize > MAX_LEGACY_FILE_READER_BYTES) {
    return {
      ok: false,
      status: 413,
      via: 'file_reader_fallback',
      error: 'File exceeds 29 MB legacy upload limit',
    };
  }

  let legacyRes: ChatFileUploadResult;
  options.onProgress?.(40);
  if (isTauriEnvironment() && !options.baseUrl && options.token === undefined) {
    legacyRes = await invokeCommand<ChatFileUploadResult>('chat_upload_file', {
      name,
      mime_type: mime,
      size: fallbackSize,
      data_base64: dataBase64,
    });
  } else {
    legacyRes = await api.uploadChatFile({
      name,
      mime_type: mime,
      size: fallbackSize,
      data_base64: dataBase64,
      user_id: input.user_id,
    });
  }

  if (legacyRes.payment_required || legacyRes.status === 402) {
    return {
      ok: false,
      status: 402,
      via: 'file_reader_fallback',
      payment_required: true,
      error: legacyRes.error || 'Subscription required (HTTP 402)',
    };
  }

  if (legacyRes.ok && Array.isArray(legacyRes.items) && legacyRes.items.length > 0) {
    const first = legacyRes.items[0];
    const fileRef = normalizeFileRef(first, {
      filename: name,
      mime_type: mime,
      size_bytes: fallbackSize,
    });
    if (fileRef) {
      options.onProgress?.(100);
      return {
        ok: true,
        status: legacyRes.status || 200,
        via: 'file_reader_fallback',
        file: fileRef,
      };
    }
  }

  const rejectedReason =
    legacyRes.error ||
    legacyRes.rejected?.[0]?.reason ||
    legacyRes.rejected?.[0]?.message ||
    'File upload failed';
  return {
    ok: false,
    status: legacyRes.status || 400,
    via: 'file_reader_fallback',
    error: rejectedReason,
  };
}

function appendOwnerQuery(path: string, ownerId?: string | null): string {
  const cleanOwner = typeof ownerId === 'string' && ownerId.trim() ? ownerId.trim() : '';
  if (!cleanOwner) return path;
  const sep = path.includes('?') ? '&' : '?';
  return `${path}${sep}owner_id=${encodeURIComponent(cleanOwner)}`;
}

/**
 * GET /v1/files — lists files filtered by project_id, conversation_id, and/or owner_id.
 */
export async function listFiles(
  options: UnifiedFileListOptions = {}
): Promise<UnifiedFileListResult> {
  const baseUrl = resolveBaseUrl(options.baseUrl);
  const token = resolveToken(options.token);
  const params = new URLSearchParams();
  if (options.projectId && options.projectId.trim()) {
    params.set('project_id', options.projectId.trim());
  }
  if (options.conversationId && options.conversationId.trim()) {
    params.set('conversation_id', options.conversationId.trim());
  }
  if (options.ownerId && options.ownerId.trim()) {
    params.set('owner_id', options.ownerId.trim());
  }
  if (typeof options.limit === 'number' && options.limit > 0) {
    params.set('limit', String(Math.round(options.limit)));
  }
  const qs = params.toString() ? `?${params.toString()}` : '';
  const resp = await gatewayFetch(`${baseUrl}/v1/files${qs}`, {
    method: 'GET',
    headers: authHeaders(token, { Accept: 'application/json' }),
  });
  if (isUnsupportedRouteStatus(resp.status)) {
    return { ok: false, status: resp.status, files: [], unsupported: true, error: `HTTP ${resp.status}` };
  }
  const payload = asRecord(await resp.json().catch(() => ({})));
  if (!resp.ok) {
    return { ok: false, status: resp.status, files: [], error: extractGatewayError(payload, resp.status) };
  }
  const rawList = Array.isArray(payload.files)
    ? payload.files
    : Array.isArray(payload.items)
      ? payload.items
      : [];
  const files = rawList
    .map((item) => normalizeFileRef(item))
    .filter((item): item is FileRef => item !== null);
  return { ok: true, status: resp.status, files };
}

/**
 * GET /v1/files/{file_id} — fetches canonical FileRef metadata.
 */
export async function getFileMetadata(
  fileId: string,
  options: FileQueryOptions = {}
): Promise<{ ok: boolean; status: number; file?: FileRef; unsupported?: boolean; error?: string }> {
  const id = fileId.trim();
  if (!id) {
    return { ok: false, status: 400, error: 'Missing file_id' };
  }
  const baseUrl = resolveBaseUrl(options.baseUrl);
  const token = resolveToken(options.token);
  const url = appendOwnerQuery(`${baseUrl}/v1/files/${encodeURIComponent(id)}`, options.ownerId);
  const resp = await gatewayFetch(url, {
    method: 'GET',
    headers: authHeaders(token, { Accept: 'application/json' }),
  });
  if (isUnsupportedRouteStatus(resp.status)) {
    return { ok: false, status: resp.status, unsupported: true, error: `HTTP ${resp.status}` };
  }
  const payload = asRecord(await resp.json().catch(() => ({})));
  if (!resp.ok) {
    return { ok: false, status: resp.status, error: extractGatewayError(payload, resp.status) };
  }
  const file = normalizeFileRef(payload);
  if (!file) {
    return { ok: false, status: resp.status, error: 'Invalid FileRef metadata payload' };
  }
  return { ok: true, status: resp.status, file };
}

/**
 * GET /v1/files/{file_id}/content — authorized binary download/preview (CORS-safe on iOS WKWebView).
 */
export async function fetchFileContent(
  fileId: string,
  options: FileQueryOptions = {}
): Promise<UnifiedFileContentResult> {
  const id = fileId.trim();
  if (!id) {
    return { ok: false, status: 400, error: 'Missing file_id' };
  }
  const baseUrl = resolveBaseUrl(options.baseUrl);
  const token = resolveToken(options.token);
  const url = appendOwnerQuery(`${baseUrl}/v1/files/${encodeURIComponent(id)}/content`, options.ownerId);
  const resp = await gatewayFetch(url, {
    method: 'GET',
    headers: authHeaders(token, { Accept: '*/*' }),
    responseBase64: true,
  });
  if (isUnsupportedRouteStatus(resp.status)) {
    return { ok: false, status: resp.status, unsupported: true, error: `HTTP ${resp.status}` };
  }
  if (!resp.ok) {
    const payload = asRecord(await resp.json().catch(() => ({})));
    return { ok: false, status: resp.status, error: extractGatewayError(payload, resp.status) };
  }

  const contentType = resp.headers.get('content-type') || 'application/octet-stream';
  const filename = extractFilenameFromHeader(resp.headers.get('content-disposition'));
  const buf = await resp.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const blob = new Blob([bytes], { type: contentType });
  return {
    ok: true,
    status: resp.status,
    blob,
    bytes,
    contentType,
    filename,
  };
}

/**
 * POST /v1/files/{file_id}/signed-url — mints a short-lived URL for sharing or extension handoff.
 */
export async function createSignedFileUrl(
  fileId: string,
  options: FileQueryOptions & { ttlSeconds?: number } = {}
): Promise<UnifiedFileSignedUrlResult> {
  const id = fileId.trim();
  if (!id) {
    return { ok: false, status: 400, error: 'Missing file_id' };
  }
  const baseUrl = resolveBaseUrl(options.baseUrl);
  const token = resolveToken(options.token);
  const body: Record<string, unknown> = {};
  if (typeof options.ttlSeconds === 'number' && options.ttlSeconds > 0) {
    body.ttl_seconds = Math.round(options.ttlSeconds);
  }
  const url = appendOwnerQuery(`${baseUrl}/v1/files/${encodeURIComponent(id)}/signed-url`, options.ownerId);
  const resp = await gatewayFetch(url, {
    method: 'POST',
    headers: authHeaders(token, {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }),
    body: JSON.stringify(body),
  });
  if (isUnsupportedRouteStatus(resp.status)) {
    return { ok: false, status: resp.status, unsupported: true, error: `HTTP ${resp.status}` };
  }
  const payload = asRecord(await resp.json().catch(() => ({})));
  if (!resp.ok) {
    return { ok: false, status: resp.status, error: extractGatewayError(payload, resp.status) };
  }
  const signedUrl =
    asNonEmptyString(payload.url) ??
    asNonEmptyString(payload.signed_url) ??
    asNonEmptyString(asRecord(payload.data).url) ??
    asNonEmptyString(asRecord(payload.data).signed_url);
  if (!signedUrl) {
    return { ok: false, status: resp.status, error: 'Gateway signed-url response missing url' };
  }
  const rawExp = payload.expires_at ?? asRecord(payload.data).expires_at;
  const expiresAt =
    typeof rawExp === 'string' || typeof rawExp === 'number' ? rawExp : null;
  return {
    ok: true,
    status: resp.status,
    url: signedUrl,
    expires_at: expiresAt,
  };
}

/**
 * DELETE /v1/files/{file_id} — deletes a stored file from Imperal File Bus.
 */
export async function deleteFile(
  fileId: string,
  options: FileQueryOptions = {}
): Promise<UnifiedFileDeleteResult> {
  const id = fileId.trim();
  if (!id) {
    return { ok: false, status: 400, file_id: id, error: 'Missing file_id' };
  }
  const baseUrl = resolveBaseUrl(options.baseUrl);
  const token = resolveToken(options.token);
  const url = appendOwnerQuery(`${baseUrl}/v1/files/${encodeURIComponent(id)}`, options.ownerId);
  const resp = await gatewayFetch(url, {
    method: 'DELETE',
    headers: authHeaders(token, { Accept: 'application/json' }),
  });
  if (isUnsupportedRouteStatus(resp.status)) {
    return { ok: false, status: resp.status, file_id: id, unsupported: true, error: `HTTP ${resp.status}` };
  }
  if (!resp.ok) {
    const payload = asRecord(await resp.json().catch(() => ({})));
    return { ok: false, status: resp.status, file_id: id, error: extractGatewayError(payload, resp.status) };
  }
  return { ok: true, status: resp.status, file_id: id };
}

/**
 * GET /v1/projects/{project_id}/sources — lists project file sources (including built-in "imperal").
 */
export async function listProjectSources(
  projectId: string,
  options: FileQueryOptions = {}
): Promise<{ ok: boolean; status: number; sources: ProjectSourceInfo[]; unsupported?: boolean; error?: string }> {
  const pid = projectId.trim();
  if (!pid) {
    return { ok: false, status: 400, sources: [], error: 'Missing project_id' };
  }
  const baseUrl = resolveBaseUrl(options.baseUrl);
  const token = resolveToken(options.token);
  const url = appendOwnerQuery(`${baseUrl}/v1/projects/${encodeURIComponent(pid)}/sources`, options.ownerId);
  const resp = await gatewayFetch(url, {
    method: 'GET',
    headers: authHeaders(token, { Accept: 'application/json' }),
  });
  if (isUnsupportedRouteStatus(resp.status)) {
    return { ok: false, status: resp.status, sources: [], unsupported: true, error: `HTTP ${resp.status}` };
  }
  const payload = asRecord(await resp.json().catch(() => ({})));
  if (!resp.ok) {
    return { ok: false, status: resp.status, sources: [], error: extractGatewayError(payload, resp.status) };
  }
  const rawList = Array.isArray(payload.sources)
    ? payload.sources
    : Array.isArray(payload.items)
      ? payload.items
      : [];
  const sources: ProjectSourceInfo[] = [];
  for (const raw of rawList) {
    const obj = asRecord(raw);
    const id = asNonEmptyString(obj.id) ?? asNonEmptyString(obj.source_id);
    if (!id) continue;
    sources.push({
      id,
      name: asNonEmptyString(obj.name) ?? asNonEmptyString(obj.label) ?? id,
      kind: asNonEmptyString(obj.kind) ?? asNonEmptyString(obj.type) ?? 'imperal',
      status: asNonEmptyString(obj.status),
      readonly: Boolean(obj.readonly),
      owner_id: asNonEmptyString(obj.owner_id) ?? options.ownerId ?? null,
      access: normalizeResourceAccess(obj.access),
    });
  }
  return { ok: true, status: resp.status, sources };
}

/**
 * GET /v1/projects/{project_id}/sources/{source_id}/files — lists files inside a project source (including built-in "imperal").
 */
export async function listProjectSourceFiles(
  projectId: string,
  sourceId = 'imperal',
  path = '',
  options: FileQueryOptions = {}
): Promise<{ ok: boolean; status: number; entries: ProjectSourceFileEntry[]; unsupported?: boolean; error?: string }> {
  const pid = projectId.trim();
  const sid = sourceId.trim() || 'imperal';
  if (!pid) {
    return { ok: false, status: 400, entries: [], error: 'Missing project_id' };
  }
  const baseUrl = resolveBaseUrl(options.baseUrl);
  const token = resolveToken(options.token);
  const params = new URLSearchParams();
  if (path.trim()) params.set('path', path.trim());
  if (options.ownerId && options.ownerId.trim()) params.set('owner_id', options.ownerId.trim());
  const qs = params.toString() ? `?${params.toString()}` : '';
  const resp = await gatewayFetch(
    `${baseUrl}/v1/projects/${encodeURIComponent(pid)}/sources/${encodeURIComponent(sid)}/files${qs}`,
    {
      method: 'GET',
      headers: authHeaders(token, { Accept: 'application/json' }),
    }
  );
  if (isUnsupportedRouteStatus(resp.status)) {
    return { ok: false, status: resp.status, entries: [], unsupported: true, error: `HTTP ${resp.status}` };
  }
  const payload = asRecord(await resp.json().catch(() => ({})));
  if (!resp.ok) {
    return { ok: false, status: resp.status, entries: [], error: extractGatewayError(payload, resp.status) };
  }
  const rawList = Array.isArray(payload.entries)
    ? payload.entries
    : Array.isArray(payload.files)
      ? payload.files
      : Array.isArray(payload.items)
        ? payload.items
        : [];
  const entries: ProjectSourceFileEntry[] = [];
  for (const raw of rawList) {
    const obj = asRecord(raw);
    const entryPath = asNonEmptyString(obj.path) ?? asNonEmptyString(obj.name) ?? asNonEmptyString(obj.filename);
    if (!entryPath) continue;
    const name =
      asNonEmptyString(obj.name) ??
      asNonEmptyString(obj.filename) ??
      entryPath.split('/').filter(Boolean).pop() ??
      entryPath;
    const kindRaw = (asNonEmptyString(obj.kind) ?? asNonEmptyString(obj.type) ?? 'file').toLowerCase();
    const access = normalizeResourceAccess(obj.access);
    entries.push({
      path: entryPath,
      name,
      kind: kindRaw === 'dir' || kindRaw === 'directory' || kindRaw === 'folder' ? 'dir' : 'file',
      size_bytes: asFiniteNumber(obj.size_bytes) ?? asFiniteNumber(obj.size),
      mime_type: asNonEmptyString(obj.mime_type) ?? asNonEmptyString(obj.content_type),
      updated_at: asNonEmptyString(obj.updated_at) ?? asNonEmptyString(obj.modified_at) ?? null,
      file_id: asNonEmptyString(obj.file_id) ?? asNonEmptyString(obj.id) ?? null,
      owner_id: asNonEmptyString(obj.owner_id) ?? access?.owner_id ?? options.ownerId ?? null,
      owner_label: asNonEmptyString(obj.owner_label) ?? access?.owner_label ?? null,
      access,
    });
  }
  return { ok: true, status: resp.status, entries };
}

/**
 * GET /v1/projects/{project_id}/sources/{source_id}/content — downloads a file from a project source with owner_id.
 */
export async function fetchProjectSourceFileContent(
  projectId: string,
  sourceId: string,
  filePath: string,
  options: FileQueryOptions = {}
): Promise<UnifiedFileContentResult> {
  const pid = projectId.trim();
  const sid = sourceId.trim() || 'imperal';
  const cleanPath = filePath.trim();
  if (!pid || !cleanPath) {
    return { ok: false, status: 400, error: 'Missing project_id or path' };
  }
  const baseUrl = resolveBaseUrl(options.baseUrl);
  const token = resolveToken(options.token);
  const params = new URLSearchParams({ path: cleanPath });
  if (options.ownerId && options.ownerId.trim()) {
    params.set('owner_id', options.ownerId.trim());
  }
  const resp = await gatewayFetch(
    `${baseUrl}/v1/projects/${encodeURIComponent(pid)}/sources/${encodeURIComponent(sid)}/content?${params.toString()}`,
    {
      method: 'GET',
      headers: authHeaders(token, { Accept: '*/*' }),
      responseBase64: true,
    }
  );
  if (isUnsupportedRouteStatus(resp.status)) {
    return { ok: false, status: resp.status, unsupported: true, error: `HTTP ${resp.status}` };
  }
  if (!resp.ok) {
    const payload = asRecord(await resp.json().catch(() => ({})));
    return { ok: false, status: resp.status, error: extractGatewayError(payload, resp.status) };
  }
  const contentType = resp.headers.get('content-type') || 'application/octet-stream';
  const filename =
    extractFilenameFromHeader(resp.headers.get('content-disposition')) ??
    cleanPath.split('/').filter(Boolean).pop();
  const buf = await resp.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const blob = new Blob([bytes], { type: contentType });
  return { ok: true, status: resp.status, blob, bytes, contentType, filename };
}

/**
 * Builds canonical extension-action parameters for passing a stored FileRef into an extension action.
 */
export function buildExtensionFileTransferParams(
  file: FileRef,
  extraParams: Record<string, unknown> = {},
  signedUrl?: string | null
): Record<string, unknown> {
  const normalized = normalizeFileRef(file) || file;
  const raw = normalized as FileRef & { url?: string | null; scope?: string };
  const resolvedUrl = signedUrl || raw.url || undefined;
  const name = normalized.filename || normalized.name || 'file';
  const mime = normalized.mime_type || 'application/octet-stream';
  const size = normalized.size_bytes ?? normalized.size ?? 0;
  const params: Record<string, unknown> = {
    ...extraParams,
    file_id: normalized.file_id,
    filename: name,
    name,
    mime_type: mime,
    mime,
    size,
    file_ref: {
      file_id: normalized.file_id,
      name,
      mime,
      size,
      sha256: normalized.sha256 ?? null,
      scope: raw.scope ?? 'extension',
      url: resolvedUrl ?? null,
    },
  };
  if (resolvedUrl) {
    params.file_url = resolvedUrl;
    params.signed_url = resolvedUrl;
  }
  return params;
}

