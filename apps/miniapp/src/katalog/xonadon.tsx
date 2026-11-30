import {
  XONADON_HOLATI_BADGE,
  namunaviyOylik,
  taqqoslashKaliti,
  type KalkulyatorSozlamalari,
  type LoyihaDto,
  type PlanirovkaDto,
  type XonadonDto,
} from '@yh/shared';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useLang, useT, type Translate } from '../i18n';
import { CalculatorIcon, ChevronRightIcon, PlanIcon } from '../icons';
import { QongiroqButton, VideoYozilishLink, YozilishButton } from '../kontent/cta';
import { href, type Route } from '../router';
import { SevimliButton, UlashishButton } from '../sevimlilar/screens';
import { useLoad } from '../useLoad';
import { formatMaydon } from './format';
import { Chizma, HolatBadge, Loaded, VideoButton, videoIchida } from './parts';
import { mln, OylikCard } from './screens';
import './xonadon.css';

// ---------------------------------------------------------------- Blok head: title + Blok chips

/** Header of a Loyiha's Planirovkalar: Loyiha name, title, one chip per Blok. */
export function BlokHead({
  loyiha,
  blokId,
  onBlok,
}: {
  loyiha: LoyihaDto;
  blokId: number | undefined;
  onBlok: (id: number) => void;
}) {
  const t = useT();
  const bloklar = loyiha.bloklar.filter((b) => b.guruhlar.length > 0);
  return (
    <>
      <div className="screen-head">
        <p className="caption muted">{loyiha.nomi}</p>
        <h1 className="h1">{t('loyiha.planirovkalar')}</h1>
      </div>
      {bloklar.length > 1 && (
        <div className="chips" role="tablist">
          {bloklar.map((b) => (
            <button
              key={b.id}
              role="tab"
              aria-selected={b.id === blokId}
              className={b.id === blokId ? 'chip active' : 'chip'}
              onClick={() => onBlok(b.id)}
            >
              {t('blok.nomi', { nomi: b.nomi })}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Xonadon kartochkasi (sevimlilar, ulashish, dojim)

export function XonadonScreen({ id }: { id: number }) {
  const lang = useLang();
  const load = useLoad(`xonadon:${id}:${lang}`, () => api.xonadon(id, lang));
  return (
    <Loaded load={load} skeleton="detail">
      {({ xonadon, planirovka }) => <Xonadon x={xonadon} p={planirovka} />}
    </Loaded>
  );
}

/** Exact price of one Xonadon: «455,5 mln so'm»; none → «Narx so'rov bo'yicha». */
export function formatXonadonNarx(t: Translate, narx: number | null): string {
  return narx === null ? t('narx.onRequest') : t('narx.som', { narx: t('narx.mln', { n: mln(narx) }) });
}

function Xonadon({ x, p }: { x: XonadonDto; p: PlanirovkaDto }) {
  const t = useT();
  const [sozlama, setSozlama] = useState<KalkulyatorSozlamalari | null>(null);
  useEffect(() => {
    if (x.narx === null) return;
    api.kalkulyator().then(({ sozlama }) => setSozlama(sozlama), () => {});
  }, [x.narx]);

  const sold = x.holat === 'sotilgan';
  const raqam = `${x.blokNomi}-${x.raqam}`;
  const kvMetr = x.narx !== null ? x.narx / x.maydon : null;
  const hisoblash: Route = { name: 'kalkulyator', planirovkaId: p.id, xonadonId: x.id };
  const planirovka: Route = { name: 'planirovka', id: p.id };

  return (
    <>
      <Chizma src={p.chizma} video={p.video}>
        <div className="chizma-actions">
          <UlashishButton p={p} x={x} />
          <SevimliButton kalit={taqqoslashKaliti('xonadon', x.id)} />
        </div>
      </Chizma>

      <div className="plan-head">
        <div className="row-between">
          <p className="caption muted">
            {p.loyihaNomi} · {t('blok.nomi', { nomi: x.blokNomi })} · № {raqam}
          </p>
          <HolatBadge holat={XONADON_HOLATI_BADGE[x.holat]} />
        </div>
        <h1 className="h1">{t('planirovka.title', { n: x.xonalar, maydon: formatMaydon(x.maydon) })}</h1>
        <p className="plan-price-line">
          <span className="price">{formatXonadonNarx(t, x.narx)}</span>
          {kvMetr !== null && <span className="caption muted">{t('planirovka.kvMetr', { narx: mln(kvMetr) })}</span>}
        </p>
      </div>

      <div className="facts">
        <div className="fact">
          <span className="caption muted">{t('xonadon.fakt.qavat')}</span>
          <b>{x.qavat}</b>
        </div>
        <div className="fact">
          <span className="caption muted">{t('xonadon.fakt.raqam')}</span>
          <b>{raqam}</b>
        </div>
        <div className="fact">
          <span className="caption muted">{t('xonadon.fakt.maydon')}</span>
          <b>{t('xonadon.m2', { n: formatMaydon(x.maydon) })}</b>
        </div>
      </div>

      {x.holat === 'bron' && <p className="note note-band">{t('xonadon.band')}</p>}
      {sold && <p className="note note-info">{t('xonadon.sotilgan')}</p>}

      {!sold &&
        (sozlama && namunaviyOylik(x.narx, sozlama) !== null ? (
          <OylikCard narx={x.narx} sozlama={sozlama} hisoblash={hisoblash} />
        ) : (
          <a className="button-secondary" href={href(hisoblash)}>
            <CalculatorIcon size={18} />
            {t('kalk.hisoblash')}
          </a>
        ))}

      {p.video && (
        <>
          {!videoIchida(p.video) && <VideoButton video={p.video} />}
          {!sold && <VideoYozilishLink loyihaId={x.loyihaId} planirovkaId={p.id} xonadonId={x.id} />}
        </>
      )}

      <a className="row-link" href={href(planirovka)}>
        <PlanIcon />
        <span>{t('xonadon.planirovkasi')}</span>
        <ChevronRightIcon />
      </a>

      {!sold && (
        <div className="sticky-actions actions-call">
          <QongiroqButton planirovkaId={p.id} xonadonId={x.id} />
          <YozilishButton primary loyihaId={x.loyihaId} planirovkaId={p.id} xonadonId={x.id} />
        </div>
      )}
    </>
  );
}
