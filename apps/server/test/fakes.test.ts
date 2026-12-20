import { describe, expect, it } from 'vitest';
import { RecordingMessenger } from '../src/adapters/messenger/recording-messenger';

// The fake Messenger stands in for Telegram in every API test, so its
// recording and failure modes must behave as documented.

describe('RecordingMessenger', () => {
  it('delivers and records messages', async () => {
    const messenger = new RecordingMessenger();
    const result = await messenger.send({ chatId: '700000001', text: 'Salom', buttons: [[{ text: 'Menyu', startapp: 'home' }]] });

    expect(result.status).toBe('delivered');
    expect(messenger.deliveredTo('700000001')).toEqual([
      { chatId: '700000001', text: 'Salom', buttons: [[{ text: 'Menyu', startapp: 'home' }]] },
    ]);
  });

  it('reports "blocked" for a Mijoz who blocked the bot, others still get messages', async () => {
    const messenger = new RecordingMessenger();
    messenger.blockBy('700000001');

    expect(await messenger.send({ chatId: '700000001', text: 'x' })).toEqual({ status: 'blocked' });
    expect((await messenger.send({ chatId: '700000002', text: 'x' })).status).toBe('delivered');
    expect(messenger.deliveredTo('700000001')).toEqual([]);
  });

  it('reports errors in error mode until recovered', async () => {
    const messenger = new RecordingMessenger();
    messenger.fail('error');
    expect((await messenger.send({ chatId: '1', text: 'x' })).status).toBe('error');

    messenger.recover();
    expect((await messenger.send({ chatId: '1', text: 'x' })).status).toBe('delivered');
    expect(messenger.sent).toHaveLength(2);
  });
});
