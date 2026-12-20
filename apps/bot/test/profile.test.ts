import type { Api } from 'grammy';
import { describe, expect, it } from 'vitest';
import { BOT_PROFILE, setBotProfile } from '../src/profile';

describe('setBotProfile', () => {
  it('fits Telegram limits', () => {
    const p = BOT_PROFILE.uz;
    expect(p.shortDescription.length).toBeLessThanOrEqual(120);
    expect(p.description.length).toBeLessThanOrEqual(512);
  });

  it('sets the Uzbek texts as default and clears the uz and ru overrides', async () => {
    const calls: string[] = [];
    const lang = (o?: { language_code?: string }) => o?.language_code ?? '-';
    const api = {
      setMyShortDescription: async (t: string, o?: { language_code?: string }) => void calls.push(`short:${lang(o)}:${t === '' ? 'clear' : 'set'}`),
      setMyDescription: async (t: string, o?: { language_code?: string }) => void calls.push(`desc:${lang(o)}:${t === '' ? 'clear' : 'set'}`),
      setMyCommands: async (_c: unknown, o?: { language_code?: string }) => void calls.push(`cmd:${lang(o)}:set`),
      deleteMyCommands: async (o?: { language_code?: string }) => void calls.push(`cmd:${lang(o)}:clear`),
    } as unknown as Api;
    await setBotProfile(api);
    expect(calls).toEqual([
      'short:-:set', 'desc:-:set', 'cmd:-:set',
      'short:uz:clear', 'desc:uz:clear', 'cmd:uz:clear',
      'short:ru:clear', 'desc:ru:clear', 'cmd:ru:clear',
    ]);
  });

  it('does not throw when Telegram fails', async () => {
    const fail = async () => { throw new Error('429'); };
    const api = { setMyShortDescription: fail, setMyDescription: fail, setMyCommands: fail, deleteMyCommands: fail } as unknown as Api;
    await expect(setBotProfile(api)).resolves.toBeUndefined();
  });
});
