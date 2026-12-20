import { EKRANLAR, type Ekran, type EkranVaqtiRequest } from '@yh/shared';
import { useEffect } from 'react';
import { href, type Route } from './router';
import { getInitData } from './telegram';

/**
 * Dashboard (12-band): how long each screen is actually visible. The time of a
 * screen is sent when the Mijoz leaves it or hides the Mini App (then counting
 * pauses until it is visible again). Fire-and-forget: a lost report only
 * makes the dashboard a little less complete.
 */

const MAX_SONIYA = 1800;

interface Joriy {
  route: Route;
  /** performance.now() when the current visible stretch started; null while hidden. */
  boshlandi: number | null;
  soniya: number;
}

let joriy: Joriy | null = null;

const korinadi = () => document.visibilityState === 'visible';

function toxtat() {
  if (joriy?.boshlandi != null) {
    joriy.soniya += (performance.now() - joriy.boshlandi) / 1000;
    joriy.boshlandi = null;
  }
}

/** The Loyiha / Planirovka / Xonadon a screen is about, as the server wants them. */
function idlar(r: Route): Pick<EkranVaqtiRequest, 'loyihaId' | 'planirovkaId' | 'xonadonId'> {
  switch (r.name) {
    case 'loyiha':
      return { loyihaId: r.id };
    case 'planirovkalar':
      return { loyihaId: r.loyihaId };
    case 'planirovka':
      return { planirovkaId: r.id };
    case 'xonadon':
      return { xonadonId: r.id };
    case 'ariza':
    case 'yozilish':
    case 'kalkulyator': {
      const x = r as { loyihaId?: number; planirovkaId?: number; xonadonId?: number };
      return {
        ...(x.loyihaId ? { loyihaId: x.loyihaId } : {}),
        ...(x.planirovkaId ? { planirovkaId: x.planirovkaId } : {}),
        ...(x.xonadonId ? { xonadonId: x.xonadonId } : {}),
      };
    }
    default:
      return {};
  }
}

function yubor() {
  toxtat();
  if (!joriy) return;
  const soniya = Math.min(Math.round(joriy.soniya), MAX_SONIYA);
  joriy.soniya = 0;
  const ekran = joriy.route.name as Ekran;
  if (soniya < 1 || !(EKRANLAR as readonly string[]).includes(ekran)) return;
  const body: EkranVaqtiRequest = { ekran, soniya, ...idlar(joriy.route) };
  // keepalive: the request survives the Mini App being closed right after.
  fetch('/api/ekran', {
    method: 'POST',
    keepalive: true,
    headers: { authorization: `tma ${getInitData()}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => {});
}

let tinglanadi = false;
function tingla() {
  if (tinglanadi) return;
  tinglanadi = true;
  document.addEventListener('visibilitychange', () => {
    if (korinadi()) {
      if (joriy && joriy.boshlandi == null) joriy.boshlandi = performance.now();
    } else {
      yubor();
    }
  });
  window.addEventListener('pagehide', yubor);
}

/** Counts the visible time of the current screen; call once, from the screen switcher. */
export function useEkranVaqti(route: Route): void {
  const kalit = href(route);
  useEffect(() => {
    tingla();
    joriy = { route, boshlandi: korinadi() ? performance.now() : null, soniya: 0 };
    return () => yubor();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one count per address, not per object
  }, [kalit]);
}
