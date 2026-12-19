import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, DEFAULT_GATEWAY_URL } from '../api';
import {
  MAX_LEGACY_FILE_READER_BYTES,
  MAX_UNIFIED_FILE_UPLOAD_BYTES,
  createSignedFileUrl,
  deleteFile,
  fetchFileContent,
  getFileMetadata,
  normalizeFileRef,
  resetFilesV1FeatureCache,
  toChatAttachmentRef,
  uploadFile,
} from '../files';

describe('Unified File Bus v1 (src/lib/files.ts)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetFilesV1FeatureCache();
    api.setBaseUrl(DEFAULT_GATEWAY_URL);
    api.setToken('eyJhbGciOiJub25lIn0.eyJ1c2VyX2lkIjoiaW1wX3VfMTIzIn0.');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('normalizes canonical /v1/files payload and converts to ChatAttachmentRef preserving file_id & document_id', () => {
    const ref = normalizeFileRef({
      file: {
        file_id: 'fil_01JXYZ',
        document_id: 'doc_01JXYZ',
        filename: 'contract.pdf',
        mime_type: 'application/pdf',
        size_bytes: 204800,
        sha256: 'deadbeef01234567',
        status: 'ready',
      },
    });
    expect(ref).toEqual({
      file_id: 'fil_01JXYZ',
      document_id: 'doc_01JXYZ',
      filename: 'contract.pdf',
      mime_type: 'application/pdf',
      size_bytes: 204800,
      sha256: 'deadbeef01234567',
      status: 'ready',
      name: 'contract.pdf',
      size: 204800,
    });

    const att = toChatAttachmentRef(ref!);
    expect(att).toEqual({
      file_id: 'fil_01JXYZ',
      document_id: 'doc_01JXYZ',
      name: 'contract.pdf',
      filename: 'contract.pdf',
      mime_type: 'application/pdf',
      size: 204800,
      size_bytes: 204800,
      sha256: 'deadbeef01234567',
      status: 'ready',
    });
  });

  it('uploads arbitrary files via POST /v1/files multipart/form-data and returns canonical FileRef', async () => {
    let seenUrl = '';
    let seenMethod = '';
    let seenBody: unknown;
    let seenAuth = '';

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenMethod = init?.method || 'GET';
      seenBody = init?.body;
      seenAuth = new Headers(init?.headers).get('Authorization') || '';
      return new Response(
        JSON.stringify({
          file_id: 'fil_wp_zip_1',
          document_id: 'doc_wp_zip_1',
          filename: 'theme-bundle.zip',
          mime_type: 'application/zip',
          size_bytes: 4096,
          sha256: 'abc123',
          status: 'ready',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const blob = new Blob([new Uint8Array([80, 75, 3, 4])], { type: 'application/zip' });
    const res = await uploadFile({
      file: blob,
      name: 'theme-bundle.zip',
      mime_type: 'application/zip',
      size: 4096,
      purpose: 'chat_attachment',
      conversation_id: 'conv_42',
    });

    expect(seenUrl).toBe(`${DEFAULT_GATEWAY_URL}/v1/files`);
    expect(seenMethod).toBe('POST');
    expect(seenAuth).toContain('Bearer ');
    expect(seenBody).toBeInstanceOf(FormData);
    const fd = seenBody as FormData;
    expect(fd.get('filename')).toBe('theme-bundle.zip');
    expect(fd.get('mime_type')).toBe('application/zip');
    expect(fd.get('purpose')).toBe('chat_attachment');
    expect(fd.get('conversation_id')).toBe('conv_42');

    expect(res.ok).toBe(true);
    expect(res.via).toBe('files_v1');
    expect(res.file?.file_id).toBe('fil_wp_zip_1');
    expect(res.file?.document_id).toBe('doc_wp_zip_1');
  });

  it('gracefully falls back to legacy file-reader when /v1/files returns 404 and caches unsupported state', async () => {
    const urls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith('/v1/files')) {
        return new Response(JSON.stringify({ detail: 'Not Found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          status: 'success',
          data: {
            items: [{ file_id: 'legacy_f_1', name: 'notes.txt', mime_type: 'text/plain', size: 5 }],
            rejected: [],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const first = await uploadFile({
      name: 'notes.txt',
      mime_type: 'text/plain',
      size: 5,
      data_base64: 'aGVsbG8=',
    });
    expect(first.ok).toBe(true);
    expect(first.via).toBe('file_reader_fallback');
    expect(first.file?.file_id).toBe('legacy_f_1');
    expect(urls).toEqual([
      `${DEFAULT_GATEWAY_URL}/v1/files`,
      `${DEFAULT_GATEWAY_URL}/v1/extensions/file-reader/call`,
    ]);

    // Second upload skips /v1/files because origin is cached as unsupported
    const second = await uploadFile({
      name: 'notes2.txt',
      mime_type: 'text/plain',
      size: 5,
      data_base64: 'aGVsbG8=',
    });
    expect(second.ok).toBe(true);
    expect(second.via).toBe('file_reader_fallback');
    expect(urls).toHaveLength(3);
    expect(urls[2]).toBe(`${DEFAULT_GATEWAY_URL}/v1/extensions/file-reader/call`);
  });

  it('enforces 100 MB limit on /v1/files and 29 MB limit on legacy fallback', async () => {
    const spy = vi.fn();
    globalThis.fetch = spy as unknown as typeof fetch;

    const tooBigV1 = await uploadFile({
      name: 'huge.mp4',
      size: MAX_UNIFIED_FILE_UPLOAD_BYTES + 1,
      data_base64: 'aGVsbG8=',
    });
    expect(tooBigV1.ok).toBe(false);
    expect(tooBigV1.status).toBe(413);
    expect(spy).not.toHaveBeenCalled();

    const tooBigLegacy = await uploadFile(
      {
        name: 'big.pdf',
        size: MAX_LEGACY_FILE_READER_BYTES + 1,
        data_base64: 'aGVsbG8=',
      },
      { preferLegacy: true }
    );
    expect(tooBigLegacy.ok).toBe(false);
    expect(tooBigLegacy.status).toBe(413);
    expect(tooBigLegacy.via).toBe('file_reader_fallback');
  });

  it('supports GET /v1/files/{id}, GET /v1/files/{id}/content, POST /v1/files/{id}/signed-url, and DELETE /v1/files/{id}', async () => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      calls.push(`${method} ${url}`);

      if (method === 'GET' && url.endsWith('/v1/files/fil_99')) {
        return new Response(
          JSON.stringify({
            file_id: 'fil_99',
            document_id: 'doc_99',
            filename: 'hero.png',
            mime_type: 'image/png',
            size_bytes: 4,
            status: 'ready',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (method === 'GET' && url.endsWith('/v1/files/fil_99/content')) {
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: {
            'Content-Type': 'image/png',
            'Content-Disposition': 'attachment; filename="hero.png"',
          },
        });
      }
      if (method === 'POST' && url.endsWith('/v1/files/fil_99/signed-url')) {
        return new Response(
          JSON.stringify({
            url: 'https://auth.imperal.io/v1/files/fil_99/dl?sig=xyz',
            expires_at: '2026-12-11T16:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (method === 'DELETE' && url.endsWith('/v1/files/fil_99')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const meta = await getFileMetadata('fil_99');
    expect(meta.ok).toBe(true);
    expect(meta.file?.filename).toBe('hero.png');
    expect(meta.file?.document_id).toBe('doc_99');

    const content = await fetchFileContent('fil_99');
    expect(content.ok).toBe(true);
    expect(content.contentType).toBe('image/png');
    expect(content.filename).toBe('hero.png');
    expect(Array.from(content.bytes || [])).toEqual([137, 80, 78, 71]);

    const signed = await createSignedFileUrl('fil_99', { ttlSeconds: 600 });
    expect(signed.ok).toBe(true);
    expect(signed.url).toBe('https://auth.imperal.io/v1/files/fil_99/dl?sig=xyz');

    const del = await deleteFile('fil_99');
    expect(del.ok).toBe(true);
    expect(del.file_id).toBe('fil_99');

    expect(calls).toEqual([
      `GET ${DEFAULT_GATEWAY_URL}/v1/files/fil_99`,
      `GET ${DEFAULT_GATEWAY_URL}/v1/files/fil_99/content`,
      `POST ${DEFAULT_GATEWAY_URL}/v1/files/fil_99/signed-url`,
      `DELETE ${DEFAULT_GATEWAY_URL}/v1/files/fil_99`,
    ]);
  });
});
