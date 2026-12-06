import type { Api } from 'grammy';
import { describe, expect, it } from 'vitest';
import { BOT_PROFILE, setBotProfile } from '../src/profile';

describe('setBotProfile', () => {
  it('fits Telegram limits', () => {
    for (const p of Object.values(BOT_PROFILE)) {
      expect(p.shortDescription.length).toBeLessThanOrEqual(120);
      expect(p.description.length).toBeLessThanOrEqual(512);
    }
  });

  it('sets texts for default, uz and ru', async () => {
    const calls: string[] = [];
    const api = {
      setMyShortDescription: async (_t: string, o: { language_code?: string }) => void calls.push(`short:${o.language_code ?? '-'}`),
      setMyDescription: async (_t: string, o: { language_code?: string }) => void calls.push(`desc:${o.language_code ?? '-'}`),
      setMyCommands: async (_c: unknown, o: { language_code?: string }) => void calls.push(`cmd:${o.language_code ?? '-'}`),
    } as unknown as Api;
    await setBotProfile(api);
    expect(calls).toEqual(['short:-', 'desc:-', 'cmd:-', 'short:uz', 'desc:uz', 'cmd:uz', 'short:ru', 'desc:ru', 'cmd:ru']);
  });

  it('does not throw when Telegram fails', async () => {
    const fail = async () => { throw new Error('429'); };
    const api = { setMyShortDescription: fail, setMyDescription: fail, setMyCommands: fail } as unknown as Api;
    await expect(setBotProfile(api)).resolves.toBeUndefined();
  });
});
