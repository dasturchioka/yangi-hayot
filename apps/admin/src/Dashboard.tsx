import type { DashboardResponse, Ekran } from '@yh/shared';
import { useCallback, useEffect, useState } from 'react';
import { adminApi, errorText } from './api';
import { ErrorBoundary } from './ErrorBoundary';
import { bugunSana } from './format';
import { KirganlarCard } from './Kirganlar';
import './voronka.css';
import './dashboard.css';

/**
 * Dashboard (mijoz tuzatishlari 2026-11-30, 12-band; Administrator): how many
 * people came this month vs last, which Loyiha draws more interest, and where
 * in the Mini App the time goes. Read from the bot database, never the CRM.
 */

const son = (n: number) => new Intl.NumberFormat('ru-RU').format(n).replace(/ /g, ' ');

const OYLAR = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
/** «2026-11» → «Noyabr 2026». */
function oyNomi(oy: string): string {
  const [y, m] = oy.split('-').map(Number) as [number, number];
  const nomi = OYLAR[m - 1]!;
  return `${nomi[0]!.toUpperCase()}${nomi.slice(1)} ${y}`;
}

function oldingi(oy: string): string {
  const [y, m] = oy.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** «1 soat 5 daq», «4 daq 10 s», «35 s». */
function vaqt(soniya: number): string {
  if (soniya < 60) return `${soniya} s`;
  const daq = Math.floor(soniya / 60);
  if (daq < 60) return `${daq} daq${soniya % 60 ? ` ${soniya % 60} s` : ''}`;
  return `${Math.floor(daq / 60)} soat${daq % 60 ? ` ${daq % 60} daq` : ''}`;
}

const EKRAN_NOMI: Record<Ekran, string> = {
  bosh: 'Bosh sahifa',
  loyihalar: 'Loyihalar ro‘yxati',
  loyiha: 'Loyiha sahifasi',
  planirovkalar: 'Loyiha planirovkalari',
  planirovka: 'Planirovka kartochkasi',
  xonadon: 'Xonadon kartochkasi',
  sevimlilar: 'Sevimlilar',
  taqqoslash: 'Taqqoslash',
  kalkulyator: 'Kalkulyator',
  sotibOlish: 'Qanday sotib olish',
  bizHaqimizda: 'Biz haqimizda',
  ariza: 'Ariza qoldirish',
  yozilish: 'Ko‘rishga yozilish',
  yozilishKorish: 'Yozilishni ko‘rish',
  yozilishKochirish: 'Yozilishni ko‘chirish',
  mening: 'Profil',
  tanlash: 'Xonadon tanlash (filtr)',
  kviz: 'Kviz',
};

export function DashboardScreen() {
  const joriyOy = bugunSana().slice(0, 7);
  const [oy, setOy] = useState(joriyOy);
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    setLoading(true);
    setError('');
    adminApi<DashboardResponse>('GET', `/dashboard?oy=${oy}`)
      .then(setData, (e) => setError(errorText(e)))
      .finally(() => setLoading(false));
  }, [oy]);
  useEffect(load, [load]);

  return (
    <div className="stack wide voronka dashboard">
      <header className="vr-head">
        <div>
          <h1 className="h2">Dashboard</h1>
          <p className="muted">{oyNomi(oy)} · Mini App va bot bo‘yicha</p>
        </div>
      </header>

      <div className="vr-filters" role="group" aria-label="Oy">
        <div className="tabs vr-tabs" role="tablist" aria-label="Oy">
          {[
            [joriyOy, 'Shu oy'],
            [oldingi(joriyOy), 'O‘tgan oy'],
          ].map(([id, label]) => (
            <button key={id} role="tab" aria-selected={oy === id} className={oy === id ? 'tab active' : 'tab'} onClick={() => setOy(id!)}>
              {label}
            </button>
          ))}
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
      {!data && loading && <p className="muted">Yuklanmoqda…</p>}
      {data && (
        <div className={loading ? 'vr-body is-loading' : 'vr-body'} aria-busy={loading}>
          <div className="db-tiles">
            <Tile title="Kirgan Mijozlar (oy)" hint="Mini App’ni ochgan yoki botda /start bosgan" qiymat={data.foydalanuvchilar} oldingiOy={data.oldingiOy} />
            <Tile title="Yangi Mijozlar" hint="Birinchi marta kelganlar" qiymat={data.yangi} oldingiOy={data.oldingiOy} />
          </div>
          <ErrorBoundary compact>
            <KirganlarCard oy={oy} />
          </ErrorBoundary>
          <Loyihalar data={data} />
          <Ekranlar data={data} />
        </div>
      )}
    </div>
  );
}

function Tile({
  title,
  hint,
  qiymat,
  oldingiOy,
}: {
  title: string;
  hint: string;
  qiymat: { joriy: number; oldingi: number };
  oldingiOy: string;
}) {
  const farq = qiymat.joriy - qiymat.oldingi;
  const foiz = qiymat.oldingi ? Math.round((farq / qiymat.oldingi) * 100) : null;
  return (
    <section className="card db-tile">
      <h2 className="small muted db-tile-title">{title}</h2>
      <p className="db-tile-n tabular">{son(qiymat.joriy)}</p>
      <p className="small db-tile-cmp">
        <span className={farq > 0 ? 'db-up' : farq < 0 ? 'db-down' : undefined}>
          {farq > 0 ? '▲' : farq < 0 ? '▼' : '='} {farq > 0 ? '+' : ''}
          {son(farq)}
          {foiz !== null && ` (${foiz > 0 ? '+' : ''}${foiz}%)`}
        </span>{' '}
        <span className="muted">
          {oyNomi(oldingiOy)}: {son(qiymat.oldingi)}
        </span>
      </p>
      <p className="small muted">{hint}</p>
    </section>
  );
}

/** Value + a bar on a light track; the track spans the column so bars compare at a glance. */
function Bar({ n, ulush }: { n: string; ulush: number }) {
  return (
    <span className="db-bar">
      <span className="db-bar-n">{n}</span>
      <span className="db-bar-track" aria-hidden>
        <span className="db-bar-fill" style={{ transform: `scaleX(${ulush})` }} />
      </span>
    </span>
  );
}

function Loyihalar({ data }: { data: DashboardResponse }) {
  const max = Math.max(1, ...data.loyihalar.map((l) => l.mijozlar));
  const bor = data.loyihalar.some((l) => l.mijozlar > 0);
  return (
    <section className="card flush vr-card" aria-labelledby="db-loyiha-title">
      <div className="vr-card-head pad">
        <h2 id="db-loyiha-title" className="title">
          Qaysi loyihaga qiziqish ko‘proq
        </h2>
        <p className="muted small">
          Qiziqqanlar — Loyiha yoki uning planirovkalarini ochgan, ariza qoldirgan yoki ko‘rishga yozilgan Mijozlar
        </p>
      </div>
      {!bor ? (
        <p className="muted pad">Bu oyda loyihalarga qiziqish bo‘lmagan.</p>
      ) : (
        <table className="vr-table vr-top db-table">
          <thead>
            <tr>
              <th className="num vr-rank">№</th>
              <th>Loyiha</th>
              <th className="db-bar-col">Qiziqqanlar</th>
              <th className="num">Ochishlar</th>
              <th className="num">Vaqt</th>
              <th className="num">Arizalar</th>
              <th className="num">Yozilishlar</th>
            </tr>
          </thead>
          <tbody>
            {data.loyihalar.map((l, i) => (
              <tr key={l.id} className={l.mijozlar ? undefined : 'db-quiet'}>
                <td className="num vr-rank">{i + 1}</td>
                <td>
                  <span className="vr-pl-name">{l.nomi}</span>
                  <span className="vr-pl-sub">{l.shahar === 'toshkent' ? 'Toshkent' : 'Navoiy'}</span>
                </td>
                <td title={`${l.mijozlar} Mijoz`}>
                  <Bar n={son(l.mijozlar)} ulush={l.mijozlar / max} />
                </td>
                <td className={l.korishlar ? 'num' : 'num is-zero'}>{son(l.korishlar)}</td>
                <td className={l.soniya ? 'num' : 'num is-zero'}>{l.soniya ? vaqt(l.soniya) : '—'}</td>
                <td className={l.arizalar ? 'num' : 'num is-zero'}>{son(l.arizalar)}</td>
                <td className={l.yozilishlar ? 'num' : 'num is-zero'}>{son(l.yozilishlar)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Ekranlar({ data }: { data: DashboardResponse }) {
  const max = Math.max(1, ...data.ekranlar.map((e) => e.soniya));
  return (
    <section className="card flush vr-card" aria-labelledby="db-ekran-title">
      <div className="vr-card-head pad">
        <h2 id="db-ekran-title" className="title">
          Qaysi sahifalarda ko‘proq vaqt o‘tkazilyapti
        </h2>
        <p className="muted small">Mini App sahifasi ekranda ko‘rinib turgan vaqt (ilova yopiq yoki fonda bo‘lsa — hisoblanmaydi)</p>
      </div>
      {data.ekranlar.length === 0 ? (
        <p className="muted pad">Bu oyda ma’lumot yo‘q.</p>
      ) : (
        <table className="vr-table vr-top db-table">
          <thead>
            <tr>
              <th className="num vr-rank">№</th>
              <th>Sahifa</th>
              <th className="db-bar-col">Jami vaqt</th>
              <th className="num">O‘rtacha</th>
              <th className="num">Ochishlar</th>
              <th className="num">Mijozlar</th>
            </tr>
          </thead>
          <tbody>
            {data.ekranlar.map((e, i) => (
              <tr key={e.ekran}>
                <td className="num vr-rank">{i + 1}</td>
                <td>
                  <span className="vr-pl-name">{EKRAN_NOMI[e.ekran] ?? e.ekran}</span>
                </td>
                <td title={vaqt(e.soniya)}>
                  <Bar n={vaqt(e.soniya)} ulush={e.soniya / max} />
                </td>
                <td className="num">{vaqt(Math.round(e.soniya / e.korishlar))}</td>
                <td className="num">{son(e.korishlar)}</td>
                <td className="num">{son(e.mijozlar)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
