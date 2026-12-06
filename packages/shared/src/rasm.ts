/** Image types the admin-panel may upload (POST /admin/api/rasm, raw body). */
export const RASM_TURLARI = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
export type RasmTuri = (typeof RASM_TURLARI)[number];

/** Upload limit; the admin-panel shrinks photos before sending, so this is a safety net. */
export const RASM_MAX_BAYT = 8 * 1024 * 1024;

/** POST /admin/api/rasm → where the image is served (same-origin path, usable wherever a /media/... path is). */
export interface RasmYuklashResponse {
  url: string;
}

/** Video types the admin-panel may upload (POST /admin/api/video, raw body). */
export const VIDEO_TURLARI = ['video/mp4', 'video/quicktime', 'video/webm'] as const;
export type VideoTuri = (typeof VIDEO_TURLARI)[number];

/** Upload limit for a video file (stored on disk, not in the database). */
export const VIDEO_MAX_BAYT = 200 * 1024 * 1024;

/** Telegram fetches a video by URL only up to 20 MB (Rassilka). */
export const TELEGRAM_VIDEO_URL_MAX_BAYT = 20 * 1024 * 1024;

/** POST /admin/api/video → where the file is served: `/api/video/<id>`. */
export interface VideoYuklashResponse {
  url: string;
  /** Size in bytes (the admin-panel warns when Telegram cannot fetch it). */
  bayt: number;
}
