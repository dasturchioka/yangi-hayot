import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adminLogin } from './support/admin';
import { createTestApp, type TestApp } from './support/test-app';

/** Enough of an MP4 for the type check: size + «ftyp» + brand, then some payload. */
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(100, 7)]);

describe('Video: admin uploads a file, the Mini App plays it', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(async () => {
    await t.close();
  });

  const upload = (headers: Record<string, string>, payload: Buffer, type = 'video/mp4') =>
    t.app.inject({ method: 'POST', url: '/admin/api/video', headers: { ...headers, 'content-type': type }, payload });

  it('stores the upload on disk and serves it publicly, with Range for seeking', async () => {
    const admin = await adminLogin(t, 'administrator');

    const res = await upload(admin, MP4);

    expect(res.statusCode).toBe(200);
    const { url, bayt } = res.json();
    expect(url).toMatch(/^\/api\/video\/[0-9a-f]{32}\.mp4$/);
    expect(bayt).toBe(MP4.length);
    expect((await upload(admin, MP4)).json().url).toBe(url); // same file → same URL

    const full = await t.app.inject({ method: 'GET', url });
    expect(full.statusCode).toBe(200);
    expect(full.headers['content-type']).toBe('video/mp4');
    expect(full.headers['accept-ranges']).toBe('bytes');
    expect(full.rawPayload.equals(MP4)).toBe(true);

    const part = await t.app.inject({ method: 'GET', url, headers: { range: 'bytes=4-11' } });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe(`bytes 4-11/${MP4.length}`);
    expect(part.body).toBe('ftypisom');

    const tail = await t.app.inject({ method: 'GET', url, headers: { range: 'bytes=-3' } });
    expect(tail.statusCode).toBe(206);
    expect(tail.rawPayload.length).toBe(3);

    const beyond = await t.app.inject({ method: 'GET', url, headers: { range: `bytes=${MP4.length}-` } });
    expect(beyond.statusCode).toBe(416);
  });

  it('refuses a file that is not a video, whatever the header says, and an empty body', async () => {
    const admin = await adminLogin(t, 'administrator');

    expect((await upload(admin, Buffer.from('not a video at all'))).statusCode).toBe(415);
    expect((await upload(admin, Buffer.alloc(0))).statusCode).toBe(400);
  });

  it('only an Administrator uploads', async () => {
    const menejer = await adminLogin(t, 'menejer');

    expect((await upload(menejer, MP4)).statusCode).toBe(403);
    expect((await upload({}, MP4)).statusCode).toBe(401);
  });

  it('answers 404 for an unknown or malformed id', async () => {
    expect((await t.app.inject({ method: 'GET', url: `/api/video/${'a'.repeat(32)}.mp4` })).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'GET', url: '/api/video/..%2F..%2Fetc%2Fpasswd' })).statusCode).toBe(404);
  });
});
