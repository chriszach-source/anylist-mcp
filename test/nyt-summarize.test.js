import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { makeSummarizer } from '../src/nyt/summarize.js';

const reply = (text, status = 200, stop_reason = 'end_turn') => async (url, init) => {
  reply.last = { url, init: { ...init, body: JSON.parse(init.body) } };
  return { ok: status === 200, status, json: async () => ({ content: [{ type: 'text', text }], stop_reason }), text: async () => 'bad key' };
};

describe('reader tips summarizer', () => {
  it('is off without an API key', () => {
    assert.equal(makeSummarizer({ apiKey: '' }), null);
  });

  it('sends the notes to the Claude API and returns the tips', async () => {
    const summarize = makeSummarizer({ apiKey: 'k', model: 'm', fetchImpl: reply('- Add saffron') });
    assert.equal(await summarize('Paella', [{ text: 'Add  saffron.', recommendedCount: 5 }]), '- Add saffron');
    const { url, init } = reply.last;
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    assert.equal(init.headers['x-api-key'], 'k');
    assert.equal(init.body.model, 'm');
    assert.match(init.body.messages[0].content, /Recipe: Paella[\s\S]*1\. \(5 readers found this helpful\) Add saffron\./);
  });

  it('returns null for NONE and no notes, and throws on API errors', async () => {
    assert.equal(await makeSummarizer({ apiKey: 'k', fetchImpl: reply('NONE') })('X', [{ text: 'a', recommendedCount: 1 }]), null);
    assert.equal(await makeSummarizer({ apiKey: 'k', fetchImpl: reply('- y') })('X', []), null);
    await assert.rejects(makeSummarizer({ apiKey: 'k', fetchImpl: reply('', 401) })('X', [{ text: 'a', recommendedCount: 1 }]), /HTTP 401: bad key/);
  });

  it('drops an unfinished last tip when the reply hit the length limit', async () => {
    const summarize = makeSummarizer({ apiKey: 'k', fetchImpl: reply('- One\n- Two\n- Thr', 200, 'max_tokens') });
    assert.equal(await summarize('X', [{ text: 'a', recommendedCount: 1 }]), '- One\n- Two');
  });
});
