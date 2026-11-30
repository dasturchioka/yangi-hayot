import type { DashboardResponse } from '@yh/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adminLogin } from './support/admin';
import { botEvent } from './support/bot';
import { blok, seedLoyiha } from './support/katalog';
import { signInitData, tmaAuth, type TelegramTestUser } from './support/init-data';
import { createTestApp, type TestApp } from './support/test-app';

const mijoz = (n: number): TelegramTestUser => ({ id: 700000300 + n, first_name: `Mijoz${n}`, language_code: 'uz' });

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp({ now: new Date('2026-10-20T07:00:00Z') }); // October, Tashkent
});
afterEach(async () => {
  await t.close();
});

const auth = (user: TelegramTestUser) => tmaAuth(signInitData(user, { authDate: t.clock.now() }));
const miniApp = (user: TelegramTestUser) => t.app.inject({ method: 'GET', url: '/api/me', headers: auth(user) });
const ekran = (user: TelegramTestUser, payload: Record<string, unknown>) =>
  t.app.inject({ method: 'POST', url: '/api/ekran', headers: auth(user), payload });

async function dashboard(oy?: string): Promise<DashboardResponse> {
  const headers = await adminLogin(t, 'administrator');
  const res = await t.app.inject({ method: 'GET', url: `/admin/api/dashboard${oy ? `?oy=${oy}` : ''}`, headers });
  expect(res.statusCode).toBe(200);
  return res.json();
}

describe('Dashboard', () => {
  it('counts the people who came this month and last: Mini App or /start, each once', async () => {
    await miniApp(mijoz(1)); // October
    await botEvent(t, mijoz(2), { type: 'start' });
    t.clock.set(new Date('2026-11-05T07:00:00Z')); // November
    await miniApp(mijoz(1));
    await miniApp(mijoz(1));
    await botEvent(t, mijoz(1), { type: 'start' });
    await miniApp(mijoz(3));

    const d = await dashboard();

    expect(d.oy).toBe('2026-11');
    expect(d.oldingiOy).toBe('2026-10');
    expect(d.foydalanuvchilar).toEqual({ joriy: 2, oldingi: 2 });
    expect(d.yangi).toEqual({ joriy: 1, oldingi: 2 });
  });

  it('ranks Loyihalar by interested Mijozlar and sums the time on their screens', async () => {
    const sayhun = await seedLoyiha(t.db, { nomi: 'Sayhun', bloklar: [blok('A', [{}])] });
    const jozibali = await seedLoyiha(t.db, { nomi: 'Jozibali Maskan', bloklar: [blok('A', [{}])] });
    const pJozibali = jozibali.bloklar[0]!.planirovkalar[0]!.id;
    for (const n of [1, 2]) await miniApp(mijoz(n));

    expect((await ekran(mijoz(1), { ekran: 'loyiha', loyihaId: jozibali.id, soniya: 40 })).statusCode).toBe(204);
    await ekran(mijoz(1), { ekran: 'planirovka', planirovkaId: pJozibali, soniya: 90 });
    await ekran(mijoz(2), { ekran: 'planirovka', planirovkaId: pJozibali, soniya: 30 });
    await ekran(mijoz(2), { ekran: 'loyiha', loyihaId: sayhun.id, soniya: 10 });
    await ekran(mijoz(2), { ekran: 'kalkulyator', soniya: 120 });

    const d = await dashboard('2026-10');

    expect(d.loyihalar.map((l) => [l.nomi, l.mijozlar, l.korishlar, l.soniya])).toEqual([
      ['Jozibali Maskan', 2, 3, 160],
      ['Sayhun', 1, 1, 10],
    ]);
    expect(d.ekranlar).toEqual([
      { ekran: 'kalkulyator', korishlar: 1, mijozlar: 1, soniya: 120 }, // equal time: by name
      { ekran: 'planirovka', korishlar: 2, mijozlar: 2, soniya: 120 },
      { ekran: 'loyiha', korishlar: 2, mijozlar: 2, soniya: 50 },
    ]);
    expect((await dashboard('2026-11')).ekranlar).toEqual([]);
  });

  it('refuses a bad screen report and is for the Administrator only', async () => {
    await miniApp(mijoz(1));
    expect((await ekran(mijoz(1), { ekran: 'nimadir', soniya: 5 })).statusCode).toBe(400);
    expect((await ekran(mijoz(1), { ekran: 'bosh', soniya: 0 })).statusCode).toBe(400);

    const menejer = await adminLogin(t, 'menejer');
    expect((await t.app.inject({ method: 'GET', url: '/admin/api/dashboard', headers: menejer })).statusCode).toBe(403);
  });
});
