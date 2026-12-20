import { api } from '../api';
import { useLang, useT, type MessageKey } from '../i18n';
import { PhoneIcon } from '../icons';
import { href } from '../router';
import { openTel, showAlert } from '../telegram';
import { useLoad } from '../useLoad';
import { telHref } from './screens';

/**
 * Bottom buttons of «Qanday sotib olish» (TZ 5-b.). «Ariza qoldirish» is the
 * katalog's ArizaButton (#9 owns it). The two below are hooks for screens
 * that other tickets build: replace the onClick with `navigate(...)` to the
 * new route, keep the component name so every caller follows.
 */

/** Opens the calculator (no Planirovka context from here → the Mijoz enters the price). */
export function HisoblashButton({ primary = false }: { primary?: boolean }) {
  const t = useT();
  return (
    <a className={primary ? 'button-primary' : 'button-secondary'} href={href({ name: 'kalkulyator' })}>
      {t('kontent.hisoblash')}
    </a>
  );
}

/**
 * Opens «Ko'rishga yozilish» (#11). Without a Loyiha (menu, «Qanday sotib olish»)
 * the Mijoz picks one on the booking screen.
 */
export function YozilishButton({
  primary = false,
  loyihaId,
  planirovkaId,
  xonadonId,
  label = 'kontent.yozilish',
}: {
  primary?: boolean;
  loyihaId?: number;
  planirovkaId?: number;
  /** The Xonadon the booking is about (#25). */
  xonadonId?: number;
  /** A shorter label where two buttons share the bottom bar. */
  label?: MessageKey;
}) {
  const t = useT();
  return (
    <a className={primary ? 'button-primary' : 'button-secondary'} href={href({ name: 'yozilish', loyihaId, planirovkaId, xonadonId })}>
      {t(label)}
    </a>
  );
}

/** «Ko'rishga yozilish» right under a video (TZ 2-b.: «video ostida»): one quiet line, not another big button. */
export function VideoYozilishLink({
  loyihaId,
  planirovkaId,
  xonadonId,
}: {
  loyihaId: number;
  planirovkaId?: number;
  xonadonId?: number;
}) {
  const t = useT();
  return (
    <a className="yz-link yz-video-link" href={href({ name: 'yozilish', loyihaId, planirovkaId, xonadonId })}>
      {t('yozilish.video')}
    </a>
  );
}

/**
 * Square phone button next to «Ko'rishga yozilish»: opens the phone's dialer
 * with the sales number from «Kontaktlar». Until the number is known (or if
 * none is set) it opens the «Ariza qoldirish» form instead.
 */
export function QongiroqButton({ planirovkaId, xonadonId }: { planirovkaId?: number; xonadonId?: number }) {
  const t = useT();
  const lang = useLang();
  const kontent = useLoad(`kontent:${lang}`, () => api.kontent(lang));
  const telefon = kontent.kind === 'ready' ? kontent.data.kontaktlar.telefon : null;
  return (
    <a
      className="button-secondary button-square"
      href={telefon ? telHref(telefon) : href({ name: 'ariza', planirovkaId, xonadonId })}
      onClick={telefon ? (e) => openTel(e, telHref(telefon)) : undefined}
      aria-label={t('planirovka.qongiroq')}
      title={t('planirovka.qongiroq')}
    >
      <PhoneIcon />
    </a>
  );
}
