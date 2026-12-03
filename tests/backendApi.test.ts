import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBackendSession, readDriveSnapshot, savePushSubscription } from '../src/api/backendApi';
import { makeDocument, revision, user } from './fixtures';

describe('backend transport', () => {
  beforeEach(() => { vi.stubEnv('VITE_API_BASE_URL', 'http://localhost:8000/api/v1'); });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  it('uses cookie authentication and exact account headers without browser Google tokens', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      revision, needsWrite: false, documents: [{ fileId: 'file', document: makeDocument() }],
    })));
    vi.stubGlobal('fetch', fetch);
    await readDriveSnapshot(user.id);
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe('http://localhost:8000/api/v1/drive/snapshot');
    expect(options.credentials).toBe('include');
    expect(options.cache).toBe('no-store');
    expect(options.headers.get('X-Textbook-User')).toBe(user.id);
    expect(options.headers.get('X-Textbook-Request')).toBe('1');
    expect(options.headers.has('Authorization')).toBe(false);
  });
  it('rejects a success response with an invalid session shape', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ user: { id: 5 } }))));
    await expect(getBackendSession()).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it('rejects invalid task descriptions before merging any remote data', async () => {
    const doc = makeDocument();
    const value = {
      ...doc, lists: [{
        ...doc.lists[0], categories: [{
          ...doc.lists[0].categories[0],
          items: [{ ...doc.lists[0].categories[0].items[0], description: 7 }],
        }]
      }]
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      revision, needsWrite: false, documents: [{ fileId: 'file', document: value }],
    }))));
    await expect(readDriveSnapshot(user.id)).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it('preserves terminal auth codes instead of treating them as connectivity failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 'session_required' }), { status: 401 })));
    await expect(getBackendSession()).rejects.toMatchObject({ status: 401, code: 'session_required' });
  });
  it('does not forward stored device IDs as forbidden notification request fields', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'new-id' })));
    vi.stubGlobal('fetch', fetch);
    const saved = { userId: user.id, id: 'old-id', timezone: 'Europe/Paris', hour: 8, minute: 0 };
    await savePushSubscription({ endpoint: 'https://push.example/sub' }, saved);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      subscription: { endpoint: 'https://push.example/sub' }, timezone: 'Europe/Paris', hour: 8, minute: 0,
    });
  });
});
