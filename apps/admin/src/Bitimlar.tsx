import {
  BITIM_MASULSIZ,
  type AdminBitimDto,
  type AdminBitimlarMetaResponse,
  type AdminBitimlarResponse,
  type AdminDto,
} from '@yh/shared';
import { Select } from '@yh/ui/select';
import { useEffect, useRef, useState } from 'react';
import { adminApi, errorText } from './api';
import { Checkbox } from './controls';
import { qachon } from './format';
import { Icon } from './icons';
import './bitimlar.css';

const PAGE = 50;

/** `#/bitimlar/<id>` → the id; `#/bitimlar` → null. */
function bitimIdFromHash(): string | null {
  const m = /^#\/?bitimlar\/([^/?]+)/.exec(window.location.hash);
  return m ? decodeURIComponent(m[1]!) : null;
}

function useBitimId(): string | null {
  const [id, setId] = useState(bitimIdFromHash);
  useEffect(() => {
    const onChange = () => setId(bitimIdFromHash());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return id;
}

export const bitimHref = (id: string) => `#/bitimlar/${encodeURIComponent(id)}`;

/**
 * «Bitimlar» (#34, both roles): Reveo CRM deals from the server's cache. A row
 * opens `#/bitimlar/<id>`; the list stays mounted under the card, so Back
 * returns to the same filters and loaded pages.
 */
export function BitimlarScreen({ admin }: { admin: AdminDto }) {
  const bitimId = useBitimId();
  const [meta, setMeta] = useState<AdminBitimlarMetaResponse | null>(null);

  useEffect(() => {
    adminApi<AdminBitimlarMetaResponse>('GET', '/bitimlar/meta').then(setMeta, () => setMeta(null));
  }, []);

  return (
    <div className="stack wide">
      {meta && !meta.connected && (
        <p className="bitim-banner" role="status">
          <strong>Reveo ulanmagan.</strong> Reveo CRM kaliti sozlanmagan: bu yerdagi Bitimlar sinov CRM'idan, haqiqiy
          ma'lumot emas.
        </p>
      )}
      {meta && admin.rol === 'administrator' && meta.missingFieldIds.length > 0 && (
        <p className="bitim-banner" role="status">
          Reveo CRM'da bu field id'lari topilmadi: {meta.missingFieldIds.join(', ')}. Server sozlamalaridagi
          REVEO_CRM_FIELD_* qiymatlarini tekshiring.
        </p>
      )}
      <div hidden={bitimId !== null} className="stack wide bitim-list">
        <BitimlarRoyxati meta={meta} />
      </div>
      {bitimId !== null && <BitimKartochka id={bitimId} />}
    </div>
  );
}

interface Filtr {
  pipelineId: string;
  stageId: string;
  assigneeId: string;
  botdan: boolean;
  kiruvchi: boolean;
  q: string;
}

const BOSH_FILTR: Filtr = { pipelineId: '', stageId: '', assigneeId: '', botdan: false, kiruvchi: false, q: '' };

function query(f: Filtr, cursor?: string): string {
  const q = new URLSearchParams({ limit: String(PAGE) });
  if (f.pipelineId) q.set('pipelineId', f.pipelineId);
  if (f.stageId) q.set('stageId', f.stageId);
  if (f.assigneeId) q.set('assigneeId', f.assigneeId);
  if (f.botdan) q.set('botdan', '1');
  if (f.kiruvchi) q.set('kiruvchi', '1');
  if (f.q.trim()) q.set('q', f.q.trim());
  if (cursor) q.set('cursor', cursor);
  return q.toString();
}

function BitimlarRoyxati({ meta }: { meta: AdminBitimlarMetaResponse | null }) {
  const [filtr, setFiltr] = useState<Filtr>(BOSH_FILTR);
  const [qidiruv, setQidiruv] = useState('');
  const [rows, setRows] = useState<AdminBitimDto[] | null>(null);
  const [jami, setJami] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  /** Answers to an older filter are dropped. */
  const seq = useRef(0);

  // Typing settles for 300 ms before the list reloads.
  useEffect(() => {
    const h = setTimeout(() => setFiltr((f) => (f.q === qidiruv ? f : { ...f, q: qidiruv })), 300);
    return () => clearTimeout(h);
  }, [qidiruv]);

  async function load(f: Filtr, after?: string) {
    const my = ++seq.current;
    setLoading(true);
    try {
      const r = await adminApi<AdminBitimlarResponse>('GET', `/bitimlar?${query(f, after)}`);
      if (my !== seq.current) return;
      // A deal changed between two pages can come again: keep the first one.
      setRows((old) => {
        if (!after || !old) return r.bitimlar;
        const seen = new Set(old.map((b) => b.id));
        return [...old, ...r.bitimlar.filter((b) => !seen.has(b.id))];
      });
      setJami(r.jami);
      setCursor(r.nextCursor);
      setError('');
    } catch (e) {
      if (my === seq.current) setError(errorText(e));
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }

  useEffect(() => {
    setRows(null);
    void load(filtr);
  }, [filtr]);

  const set = (patch: Partial<Filtr>) => setFiltr((f) => ({ ...f, ...patch }));
  const pipeline = meta?.pipelines.find((p) => p.id === filtr.pipelineId);
  const qolgan = rows ? jami - rows.length : 0;
  const filtrlangan = JSON.stringify({ ...filtr, q: qidiruv }) !== JSON.stringify(BOSH_FILTR);

  return (
    <>
      <header className="row between">
        <div>
          <h1 className="h2">Bitimlar</h1>
          <p className="muted">Reveo CRM'dagi barcha Sotuv voronkalari · {rows ? `${jami} ta Bitim` : 'yuklanmoqda…'}</p>
        </div>
      </header>
      {error && <p className="error">{error}</p>}
      <section className="card flush">
        <div className="bitim-toolbar">
          <label className="bitim-search">
            <Icon name="search" size={18} />
            <input
              type="search"
              placeholder="Nom, kontakt ismi yoki telefoni"
              aria-label="Bitimni nomi, kontakt ismi yoki telefoni bo'yicha qidirish"
              value={qidiruv}
              maxLength={200}
              onChange={(e) => setQidiruv(e.target.value)}
            />
          </label>
          <Select<string>
            aria-label="Voronka"
            className="bitim-filtr"
            value={filtr.pipelineId}
            options={[
              { value: '', label: 'Barcha voronkalar' },
              ...(meta?.pipelines.map((p) => ({ value: p.id, label: p.name })) ?? []),
            ]}
            onChange={(pipelineId) => set({ pipelineId, stageId: '' })}
          />
          <Select<string>
            aria-label="Bosqich"
            className="bitim-filtr"
            value={filtr.stageId}
            disabled={!pipeline}
            options={[
              { value: '', label: pipeline ? 'Barcha bosqichlar' : 'Bosqich (avval voronka)' },
              ...(pipeline?.stages.map((s) => ({ value: s.id, label: s.name })) ?? []),
            ]}
            onChange={(stageId) => set({ stageId })}
          />
          <Select<string>
            aria-label="Mas'ul"
            className="bitim-filtr"
            value={filtr.assigneeId}
            options={[
              { value: '', label: "Barcha mas'ullar" },
              { value: BITIM_MASULSIZ, label: "Mas'ulsiz" },
              ...(meta?.members.map((m) => ({ value: m.id, label: m.active ? m.name : `${m.name} (nofaol)` })) ?? []),
            ]}
            onChange={(assigneeId) => set({ assigneeId })}
          />
          <Checkbox checked={filtr.botdan} onChange={(e) => set({ botdan: e.target.checked })}>
            Faqat botdan
          </Checkbox>
          <Checkbox checked={filtr.kiruvchi} onChange={(e) => set({ kiruvchi: e.target.checked })}>
            Kiruvchi
          </Checkbox>
          {filtrlangan && (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setQidiruv('');
                setFiltr(BOSH_FILTR);
              }}
            >
              Tozalash
            </button>
          )}
        </div>
        <table className="table bitim-table">
            <thead>
              <tr>
                <th>Nom</th>
                <th>Bosqich</th>
                <th>Mas'ul</th>
                <th>Kontakt</th>
                <th className="num">Summa</th>
                <th>Oxirgi o'zgarish</th>
              </tr>
            </thead>
            <tbody>
              {rows?.map((b) => (
                <tr key={b.id} className="clickable" onClick={() => (window.location.hash = bitimHref(b.id))}>
                  <td>
                    <a href={bitimHref(b.id)} onClick={(e) => e.stopPropagation()}>
                      {b.title || 'Nomsiz'}
                    </a>
                    {(b.inbox || b.botdan) && (
                      <span className="bitim-badges">
                        {b.inbox && <span className="badge kiruvchi">Kiruvchi</span>}
                        {b.botdan && <span className="badge botdan">Botdan</span>}
                      </span>
                    )}
                  </td>
                  <td>
                    <span className={`bitim-stage ${b.stage.kind}`}>{b.stage.name ?? b.stage.id}</span>
                    <br />
                    <span className="muted small">{b.pipeline.name ?? b.pipeline.id}</span>
                  </td>
                  <td>{b.assignee ? (b.assignee.name ?? b.assignee.id) : <span className="muted">—</span>}</td>
                  <td>
                    {b.contact ? (
                      <>
                        {b.contact.name || <span className="muted">Ismsiz</span>}
                        {b.contact.phones.length > 0 && (
                          <>
                            <br />
                            <span className="muted small nowrap">
                              {formatPhone(b.contact.phones[0]!)}
                              {b.contact.phones.length > 1 && ` +${b.contact.phones.length - 1}`}
                            </span>
                          </>
                        )}
                      </>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="num nowrap">{summa(b.amount, b.currency)}</td>
                  <td className="nowrap">{qachon(b.updatedAt)}</td>
                </tr>
              ))}
              {rows?.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted">
                    {filtrlangan ? 'Bu filtrlar bo‘yicha Bitim topilmadi' : "Keshda hali Bitim yo'q"}
                  </td>
                </tr>
              )}
              {rows === null && !error && (
                <tr>
                  <td colSpan={6} className="muted">
                    Yuklanmoqda…
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        {rows && cursor && qolgan > 0 && (
          <p className="pad row between">
            <span className="muted small">
              {rows.length} / {jami}
            </span>
            <button type="button" disabled={loading} onClick={() => load(filtr, cursor)}>
              {loading ? 'Yuklanmoqda…' : `Yana ${Math.min(PAGE, qolgan)} ta`}
            </button>
          </p>
        )}
      </section>
    </>
  );
}

/** Until the card (#35): where the link leads, and the way back. */
function BitimKartochka({ id }: { id: string }) {
  return (
    <section className="card stack">
      <a href="#/bitimlar" className="muted small">
        ← Bitimlar
      </a>
      <h1 className="h2">Bitim {id}</h1>
      <p className="muted">Bitim kartochkasi keyingi bosqichda qo'shiladi.</p>
    </section>
  );
}

/** «+998 90 123 45 67»; other numbers as Reveo CRM has them. */
function formatPhone(p: string): string {
  const m = /^\+998(\d{2})(\d{3})(\d{2})(\d{2})$/.exec(p);
  return m ? `+998 ${m[1]} ${m[2]} ${m[3]} ${m[4]}` : p;
}

function summa(amount: number | null, currency: string | null): string {
  if (amount === null) return '—';
  const n = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(amount).replace(/\s/g, '\u00a0');
  return `${n} ${currency === 'UZS' || currency === null ? "so'm" : currency}`;
}
