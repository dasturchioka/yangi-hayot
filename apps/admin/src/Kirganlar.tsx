import type { KirganlarResponse } from '@yh/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { adminApi, errorText } from './api';
import { bugunSana } from './format';

/**
 * «Kirgan Mijozlar»: how many Mijozlar came in the last 1 / 5 / 10 / 30 days
 * (Mini App opened or /start pressed), as tiles and as a 30-day chart or table.
 * Follows the month chosen on the Dashboard: the windows end today for the current
 * month and on the last day of a past one.
 */

const son = (n: number) => new Intl.NumberFormat('ru-RU').format(n).replace(/ /g, ' ');
const kunOy = (sana: string) => `${sana.slice(8, 10)}.${sana.slice(5, 7)}`;

const ORALIQ_NOMI: Record<number, string> = { 1: 'Bugun', 5: 'Oxirgi 5 kun', 10: 'Oxirgi 10 kun', 30: 'Oxirgi 30 kun' };

/** The smallest even-friendly step (1 / 2 / 4 / 6 / 8 × 10ⁿ) at or above `n`: the axis halves into whole numbers. */
function yumaloq(n: number): number {
  if (n <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(n));
  return [1, 2, 4, 6, 8, 10].map((k) => k * p).find((v) => v >= n) ?? n;
}

type Rejim = 'jamlangan' | 'kunlik';
type Korinish = 'grafik' | 'jadval';

const H = 150;
const CH = { l: 30, r: 8, t: 14, b: 20 };

/** Width of an element, kept up to date, so the chart draws at true pixel size (text never stretches). */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e!.contentRect.width)));
    ro.observe(el);
    setW(Math.floor(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

function Grafik({ kunlar, rejim }: { kunlar: KirganlarResponse['kunlar']; rejim: Rejim }) {
  const [ref, W] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const qiymat = kunlar.map((k) => (rejim === 'jamlangan' ? k.jamlangan : k.kunlik));
  const max = yumaloq(Math.max(...qiymat));
  const iw = Math.max(0, W - CH.l - CH.r);
  const ih = H - CH.t - CH.b;
  const slot = iw / kunlar.length;
  const x = (i: number) => CH.l + slot * i + slot / 2;
  const y = (v: number) => CH.t + ih - (v / max) * ih;
  const ticks = [0, max / 2, max];
  const nuqta = qiymat.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  const oxirgi = qiymat.length - 1;

  return (
    <div ref={ref} className="kg-chart-wrap">
      {W > 0 && (
        <svg
          className="kg-chart"
          width={W}
          height={H}
          role="group"
          aria-label="Kunlar bo‘yicha kirgan Mijozlar. Strelkalar bilan kunlarni almashtiring"
          tabIndex={0}
          onKeyDown={(e) => {
            const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
            if (step) setHover((h) => Math.min(oxirgi, Math.max(0, (h ?? oxirgi + (step > 0 ? -1 : 1)) + step)));
            else if (e.key === 'Home') setHover(0);
            else if (e.key === 'End') setHover(oxirgi);
            else if (e.key === 'Escape') setHover(null);
            else return;
            e.preventDefault();
          }}
          onBlur={() => setHover(null)}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line className="kg-grid" x1={CH.l} x2={W - CH.r} y1={y(t)} y2={y(t)} />
              <text className="kg-axis" x={CH.l - 6} y={y(t) + 4} textAnchor="end">
                {son(t)}
              </text>
            </g>
          ))}
          {kunlar.map((k, i) =>
            i % 6 === 0 || i === oxirgi ? (
              <text key={k.sana} className="kg-axis" x={x(i)} y={H - 4} textAnchor={i === oxirgi ? 'end' : 'middle'}>
                {kunOy(k.sana)}
              </text>
            ) : null,
          )}
          {rejim === 'kunlik' ? (
            qiymat.map((v, i) => (
              <rect
                key={kunlar[i]!.sana}
                className={i === oxirgi ? 'kg-bar is-today' : 'kg-bar'}
                x={x(i) - Math.min(5, Math.max(1.5, slot * 0.25))}
                width={Math.min(10, Math.max(3, slot * 0.5))}
                y={y(v)}
                height={Math.max(v > 0 ? 2 : 0, CH.t + ih - y(v))}
                rx={1.5}
              />
            ))
          ) : (
            <>
              <polygon className="kg-area" points={`${x(0)},${y(0)} ${nuqta.join(' ')} ${x(oxirgi)},${y(0)}`} />
              <polyline className="kg-line" points={nuqta.join(' ')} />
              <circle className="kg-dot" cx={x(oxirgi)} cy={y(qiymat[oxirgi]!)} r={3.5} />
            </>
          )}
          {hover !== null && (
            <g className="kg-hover" pointerEvents="none">
              {rejim === 'jamlangan' && <circle className="kg-dot" cx={x(hover)} cy={y(qiymat[hover]!)} r={4} />}
              <text
                className="kg-value"
                x={Math.min(W - CH.r - 8, Math.max(CH.l + 8, x(hover)))}
                y={y(qiymat[hover]!) - 8}
                textAnchor="middle"
              >
                {kunOy(kunlar[hover]!.sana)} · {son(qiymat[hover]!)}
              </text>
            </g>
          )}
          {kunlar.map((k, i) => (
            <rect
              key={`hit-${k.sana}`}
              className="kg-hit"
              x={x(i) - slot / 2}
              y={CH.t}
              width={slot}
              height={ih}
              onPointerEnter={() => setHover(i)}
              onPointerDown={() => setHover(i)}
              onPointerLeave={(e) => e.pointerType === 'mouse' && setHover((h) => (h === i ? null : h))}
            />
          ))}
        </svg>
      )}
    </div>
  );
}

function Jadval({ kunlar }: { kunlar: KirganlarResponse['kunlar'] }) {
  return (
    <div className="kg-table-wrap">
      <table className="vr-table">
        <thead>
          <tr>
            <th>Sana</th>
            <th className="num">Shu kuni kirgan</th>
            <th className="num">Shu kungacha jami</th>
          </tr>
        </thead>
        <tbody>
          {[...kunlar].reverse().map((k) => (
            <tr key={k.sana} className={k.kunlik ? undefined : 'db-quiet'}>
              <td>{kunOy(k.sana)}</td>
              <td className="num tabular">{son(k.kunlik)}</td>
              <td className="num tabular">{son(k.jamlangan)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Toggle<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="tabs kg-tabs" role="tablist" aria-label={label}>
      {options.map(([id, text]) => (
        <button key={id} role="tab" aria-selected={value === id} className={value === id ? 'tab active' : 'tab'} onClick={() => onChange(id)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function KirganlarCard({ oy }: { oy: string }) {
  const [data, setData] = useState<KirganlarResponse | null>(null);
  const [error, setError] = useState('');
  const [rejim, setRejim] = useState<Rejim>('jamlangan');
  const [korinish, setKorinish] = useState<Korinish>('grafik');

  const load = useCallback(() => {
    setError('');
    adminApi<KirganlarResponse>('GET', `/dashboard/kirganlar?oy=${oy}`).then(setData, (e) => setError(errorText(e)));
  }, [oy]);
  useEffect(load, [load]);

  return (
    <section className="card kg" aria-labelledby="kg-title">
      <div className="kg-head">
        <h2 id="kg-title" className="title" title="Mini App’ni ochgan yoki botda /start bosgan; har bir Mijoz bir marta sanaladi">
          Kirgan Mijozlar
          {data && data.tugash !== bugunSana() && <span className="kg-until"> · {kunOy(data.tugash)} gacha</span>}
        </h2>
        <div className="kg-controls">
          <Toggle label="Hisoblash" value={rejim} onChange={setRejim} options={[['jamlangan', 'Jamlangan'], ['kunlik', 'Kunlik']]} />
          <Toggle label="Ko‘rinish" value={korinish} onChange={setKorinish} options={[['grafik', 'Grafik'], ['jadval', 'Jadval']]} />
        </div>
      </div>

      {error && (
        <p className="error">
          {error}{' '}
          <button className="link" onClick={load}>
            Qayta urinish
          </button>
        </p>
      )}
      {!data && !error && <p className="muted small">Yuklanmoqda…</p>}
      {data && (
        <>
          <dl className="kg-stats">
            {data.oraliqlar.map((o) => (
              <div key={o.kun} className="kg-stat">
                <dt className="small muted">{o.kun === 1 && data.tugash !== bugunSana() ? kunOy(data.tugash) : ORALIQ_NOMI[o.kun]}</dt>
                <dd className="kg-n tabular">{son(o.soni)}</dd>
              </div>
            ))}
          </dl>
          <p className="small muted kg-note">Oxirgi kunlar kalendar oyga emas, tanlangan oyning oxirgi kunidan orqaga hisoblanadi.</p>
          {korinish === 'grafik' ? <Grafik kunlar={data.kunlar} rejim={rejim} /> : <Jadval kunlar={data.kunlar} />}
        </>
      )}
    </section>
  );
}
