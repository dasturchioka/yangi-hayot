import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform, type Readable } from 'node:stream';
import { VIDEO_MAX_BAYT, type VideoTuri, type VideoYuklashResponse } from '@yh/shared';
import type { FastifyInstance } from 'fastify';

const KENGAYTMA: Record<VideoTuri, string> = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' };
const MIME: Record<string, VideoTuri> = { mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' };

/** The real type from the file's first bytes; the Content-Type header is only a claim. */
export function videoTuri(b: Buffer): VideoTuri | null {
  if (b.length >= 12 && b.toString('ascii', 4, 8) === 'ftyp') {
    return b.toString('ascii', 8, 10) === 'qt' ? 'video/quicktime' : 'video/mp4';
  }
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
  return null;
}

const ID = /^([0-9a-f]{32})\.(mp4|mov|webm)$/;

class TooLarge extends Error {}

/**
 * POST /video (under /admin/api, Administrator): the raw video file as the body.
 * Streamed to `mediaDir` (never held in memory, not in the database: videos are
 * large), named by content hash, so the same file uploaded again gives the same URL.
 * No `mediaDir` configured → 503.
 */
export async function adminVideoRoutes(app: FastifyInstance, deps: { mediaDir?: string }) {
  app.addContentTypeParser(/^video\//, (_req, payload, done) => done(null, payload));

  app.post('/video', { bodyLimit: VIDEO_MAX_BAYT }, async (req, reply): Promise<VideoYuklashResponse | void> => {
    if (!deps.mediaDir) return reply.code(503).send({ error: 'media_sozlanmagan' });
    const body = req.body as Readable | undefined;
    if (!body || typeof (body as Readable).pipe !== 'function') return reply.code(400).send({ error: 'video_kerak' });

    const dir = join(deps.mediaDir, 'video');
    await mkdir(dir, { recursive: true });
    const tmp = join(dir, `.${randomUUID()}.part`);
    const hash = createHash('sha256');
    let bayt = 0;
    let head = Buffer.alloc(0);
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        bayt += chunk.length;
        if (bayt > VIDEO_MAX_BAYT) return cb(new TooLarge());
        if (head.length < 16) head = Buffer.concat([head, chunk.subarray(0, 16 - head.length)]);
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(body, counter, createWriteStream(tmp));
    } catch (err) {
      await rm(tmp, { force: true });
      if (err instanceof TooLarge) return reply.code(413).send({ error: 'video_katta' });
      throw err;
    }
    const mime = bayt > 0 ? videoTuri(head) : null;
    if (!mime) {
      await rm(tmp, { force: true });
      return reply.code(bayt === 0 ? 400 : 415).send({ error: bayt === 0 ? 'video_kerak' : 'video_turi' });
    }
    const id = `${hash.digest('hex').slice(0, 32)}.${KENGAYTMA[mime]}`;
    await rename(tmp, join(dir, id));
    return { url: `/api/video/${id}`, bayt };
  });
}

/**
 * GET /video/:id (under /api, public: <video> cannot send credentials). Answers
 * Range requests (206), which phones need to start and seek a video. Content
 * never changes for an id.
 */
export async function videoRoutes(app: FastifyInstance, deps: { mediaDir?: string }) {
  app.get<{ Params: { id: string } }>('/video/:id', async (req, reply) => {
    const m = ID.exec(req.params.id);
    if (!m || !deps.mediaDir) return reply.code(404).send({ error: 'not_found' });
    const path = join(deps.mediaDir, 'video', req.params.id);
    const size = await stat(path).then(
      (s) => (s.isFile() ? s.size : null),
      () => null,
    );
    if (size === null) return reply.code(404).send({ error: 'not_found' });

    reply
      .header('content-type', MIME[m[2]!]!)
      .header('accept-ranges', 'bytes')
      .header('cache-control', 'public, max-age=31536000, immutable')
      .header('x-content-type-options', 'nosniff');

    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (!range || (range[1] === '' && range[2] === '')) {
      return reply.header('content-length', size).send(createReadStream(path));
    }
    let start: number;
    let end: number;
    if (range[1] === '') {
      // bytes=-N: the last N bytes
      start = Math.max(0, size - Number(range[2]));
      end = size - 1;
    } else {
      start = Number(range[1]);
      end = range[2] === '' ? size - 1 : Math.min(Number(range[2]), size - 1);
    }
    if (start >= size || start > end) {
      return reply.code(416).header('content-range', `bytes */${size}`).send();
    }
    return reply
      .code(206)
      .header('content-range', `bytes ${start}-${end}/${size}`)
      .header('content-length', end - start + 1)
      .send(createReadStream(path, { start, end }));
  });
}
