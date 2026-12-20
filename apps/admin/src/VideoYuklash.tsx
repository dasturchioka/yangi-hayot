import { TELEGRAM_VIDEO_URL_MAX_BAYT, VIDEO_MAX_BAYT, type VideoYuklashResponse } from '@yh/shared';
import { useId, useRef, useState } from 'react';
import { Icon } from './icons';
import './rasm.css';

/** An uploaded file (served by our server), as opposed to a t.me / YouTube link. */
export const isVideoFayl = (v: string | null | undefined): boolean => !!v && v.startsWith('/api/video/');

const MB = (b: number) => `${Math.round(b / 1024 / 1024)} MB`;

/**
 * Uploads with XMLHttpRequest, not fetch: only it reports upload progress,
 * which a 100 MB video needs.
 */
function yukla(file: File, onProgress: (foiz: number) => void): Promise<VideoYuklashResponse> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/admin/api/video');
    xhr.withCredentials = true;
    xhr.setRequestHeader('content-type', file.type || 'video/mp4');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      if (xhr.status === 200) return resolve(JSON.parse(xhr.responseText) as VideoYuklashResponse);
      reject(
        new Error(
          xhr.status === 415
            ? 'Bu fayl video emas yoki turi qo‘llanmaydi (MP4, MOV yoki WebM)'
            : xhr.status === 413
              ? `Video juda katta (${MB(VIDEO_MAX_BAYT)} dan oshmasin)`
              : xhr.status === 403
                ? 'Video yuklash faqat Administrator uchun'
                : xhr.status === 503
                  ? 'Serverda video papkasi sozlanmagan (MEDIA_DIR)'
                  : 'Yuklab bo‘lmadi, qayta urinib ko‘ring',
        ),
      );
    };
    xhr.onerror = () => reject(new Error('Yuklab bo‘lmadi, internetni tekshirib qayta urinib ko‘ring'));
    xhr.send(file);
  });
}

/**
 * One video: an uploaded file (MP4 / MOV / WebM, played inside the Mini App) or
 * a link (t.me post or YouTube). Uploading replaces the link and vice versa.
 *
 * `telegram`: the video goes out through Telegram (Rassilka) — it fetches a file
 * by URL only up to 20 MB, so a bigger file is refused here.
 */
export function VideoYuklash({
  label,
  value,
  onChange,
  linkHint = 't.me yoki YouTube havolasi',
  linkPlaceholder = 'https://youtu.be/…',
  telegram = false,
}: {
  label: string;
  value: string | null;
  onChange: (v: string | null) => void;
  linkHint?: string;
  linkPlaceholder?: string;
  telegram?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [foiz, setFoiz] = useState<number | null>(null);
  const [error, setError] = useState('');
  const busy = foiz !== null;
  const fayl = isVideoFayl(value);
  const max = telegram ? TELEGRAM_VIDEO_URL_MAX_BAYT : VIDEO_MAX_BAYT;

  async function take(file: File | undefined) {
    if (!file) return;
    setError('');
    if (!file.type.startsWith('video/')) return setError('Faqat video: MP4, MOV yoki WebM');
    if (file.size > max) {
      return setError(
        telegram
          ? `Telegram ${MB(max)} gacha videoni yuboradi — kichikroq fayl tanlang yoki havola bering`
          : `Video ${MB(max)} dan oshmasin`,
      );
    }
    setFoiz(0);
    try {
      onChange((await yukla(file, setFoiz)).url);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setFoiz(null);
    }
  }

  return (
    <div className="field rasm-field">
      <span id={`${id}-l`}>{label}</span>
      <div className="rasm-one">
        <button
          type="button"
          className={fayl ? 'rasm-tile filled' : 'rasm-tile'}
          aria-labelledby={`${id}-l`}
          aria-busy={busy || undefined}
          onClick={() => input.current?.click()}
          disabled={busy}
        >
          {fayl && value ? <video src={value} muted preload="metadata" /> : <Icon name="video" size={24} />}
          {busy && (
            <span className="rasm-busy">
              <Icon name="loader" size={20} className="spin" />
            </span>
          )}
        </button>
        <div className="rasm-side">
          <div className="rasm-actions">
            <button type="button" className="small" onClick={() => input.current?.click()} disabled={busy}>
              {busy ? `Yuklanmoqda… ${foiz}%` : fayl ? 'Almashtirish' : 'Video yuklash'}
            </button>
            {value && !busy && (
              <button type="button" className="small rasm-remove" onClick={() => onChange(null)}>
                O‘chirish
              </button>
            )}
          </div>
          <p className="rasm-hint">
            MP4, MOV yoki WebM, {MB(max)} gacha. {telegram ? '' : 'Mini App ichida o‘ynaydi.'}
          </p>
          {error && (
            <p className="rasm-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
      <label className="field video-link">
        <span className="small muted">yoki {linkHint}</span>
        <input
          value={fayl ? '' : (value ?? '')}
          placeholder={fayl ? 'Yuklangan video ishlatilmoqda' : linkPlaceholder}
          onChange={(e) => onChange(e.target.value || null)}
          disabled={busy}
        />
      </label>
      <input
        ref={input}
        type="file"
        accept="video/mp4,video/quicktime,video/webm"
        hidden
        onChange={(e) => {
          void take(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
    </div>
  );
}
