import test from 'node:test';
import assert from 'node:assert/strict';
import { detect, engines, look, others, romanize, ready, speechUrls } from '../ui/engines.js';

const settings = { zh: 'zh-TW', deeplKey: 'k:fx', aiUrl: 'https://ai.test/v1/', aiKey: 'sk', aiModel: 'm' };
const fake = (status, body) => {
  const post = async (...args) => { post.call = args; return [status, typeof body === 'string' ? body : JSON.stringify(body)]; };
  return post;
};

test('detect', () => {
  assert.equal(detect('明日の会議は十時からです'), 'ja');
  assert.equal(detect('ミーティング'), 'ja');
  assert.equal(detect('今天下午開會'), 'zh');
  assert.equal(detect('用 React hook 實作'), 'zh');
  assert.equal(detect('史蒂芬・金'), 'zh'); // the middle dot is not kana
  assert.equal(detect('会議資料'), 'zh'); // known limit
  assert.equal(detect('Hello world 123'), 'en');
});

test('others', () => assert.deepEqual(others('zh'), ['en', 'ja']));

test('google joins segments and form-encodes the text', async () => {
  const post = fake(200, [[['你好。', 'Hi.'], ['a & b', 'x'], [null, null, 'translit']], null, 'en']);
  assert.equal(await engines.google(post, { text: 'Hi. a&b=c\n+', from: 'en', to: 'zh', settings }), '你好。a & b');
  assert.match(post.call[0], /sl=en&tl=zh-TW&dt=t/);
  assert.equal(new URLSearchParams(post.call[2]).get('q'), 'Hi. a&b=c\n+');
});

test('google retries one server error, not a 429', async () => {
  const run = async (...statuses) => {
    let calls = 0;
    const post = async () => [statuses[calls++], '[[["嗨"]]]'];
    const text = await engines.google(post, { text: 'Hi', from: 'en', to: 'zh', settings }).catch((e) => e.message);
    return [calls, text];
  };
  assert.deepEqual(await run(500, 200), [2, '嗨']);
  assert.deepEqual(await run(500, 500), [2, 'HTTP 500']);
  assert.equal((await run(429, 200))[0], 1);
});

test('deepl picks host and Chinese variant', async () => {
  const post = fake(200, { translations: [{ text: '嗨' }] });
  assert.equal(await engines.deepl(post, { text: 'Hi', from: 'en', to: 'zh', settings }), '嗨');
  assert.equal(post.call[0], 'https://api-free.deepl.com/v2/translate');
  assert.equal(JSON.parse(post.call[2]).target_lang, 'ZH-HANT');
  await engines.deepl(post, { text: 'Hi', from: 'en', to: 'zh', settings: { ...settings, deeplKey: 'pro', zh: 'zh-CN' } });
  assert.equal(post.call[0], 'https://api.deepl.com/v2/translate');
  assert.equal(JSON.parse(post.call[2]).target_lang, 'ZH-HANS');
});

test('ai', async () => {
  const post = fake(200, { choices: [{ message: { content: ' こんにちは\n' } }] });
  assert.equal(await engines.ai(post, { text: '你好', from: 'zh', to: 'ja', settings }), 'こんにちは');
  assert.equal(post.call[0], 'https://ai.test/v1/chat/completions');
});

test('look sends the picture and understands an empty one', async () => {
  const answer = (content) => fake(200, { choices: [{ message: { content } }] });
  const post = answer(' 会議\n');
  assert.equal(await look(post, 'data:image/png;base64,AA', settings), '会議');
  assert.equal(JSON.parse(post.call[2]).messages[1].content[0].image_url.url, 'data:image/png;base64,AA');
  assert.equal(await look(answer('NO_TEXT'), 'data:,', settings), '');
});

test('failures become readable errors', async () => {
  const args = { text: 'x', from: 'en', to: 'zh', settings };
  await assert.rejects(engines.google(fake(429, '<html>'), args), /429/);
  await assert.rejects(engines.google(fake(200, '<html>'), args), /看不懂/);
  await assert.rejects(engines.deepl(fake(403, { message: 'Forbidden' }), args), /HTTP 403 Forbidden/);
  await assert.rejects(engines.ai(fake(401, { error: { message: 'bad key' } }), args), /bad key/);
});

test('speech is cut into pieces Google accepts, losing nothing', () => {
  const parts = (text) => speechUrls(text, 'en').map((u) => new URL(u).searchParams.get('q'));
  assert.deepEqual(parts('Pi is 3.14. Hi & bye'), ['Pi is 3.14. Hi & bye']);
  assert.deepEqual(parts(' \n'), []);
  const sentence = 'Pi is 3.14 today. ';
  assert.ok(parts(sentence.repeat(30)).slice(0, -1).every((p) => p.endsWith('today.')));
  for (const text of [sentence.repeat(30), '今天天氣很好。'.repeat(80), 'word '.repeat(120), 'x'.repeat(450), `Hi. ${'字'.repeat(300)}`]) {
    assert.ok(parts(text).every((p) => p.length <= 200));
    assert.equal(parts(text).join('').replace(/\s/g, ''), text.replace(/\s/g, ''));
  }
});

test('ready', () => {
  const empty = { deeplKey: '', aiUrl: '', aiModel: '' };
  assert.deepEqual(['google', 'deepl', 'ai'].map((e) => ready(e, empty)), [true, false, false]);
  assert.deepEqual(['google', 'deepl', 'ai'].map((e) => ready(e, settings)), [true, true, true]);
});

test('romanize gives one reading per line', async () => {
  const answer = (reading) => fake(200, [[[null, null, null, reading]]]);
  const post = answer("`yakusoku shita' ‖ e…");
  assert.deepEqual(await romanize(post, ['「約束した」', 'え…']), ["'Yakusoku shita'", 'E…']);
  assert.match(post.call[0], /dt=rm/);
  assert.deepEqual(await romanize(answer('a b'), ['あ', 'び']), ['a b']);
  const mixed = answer('hai ‖ kaigi');
  assert.deepEqual(await romanize(mixed, ['はい', 'Press any key', '会議', '「12」']), ['Hai', '', 'Kaigi', '']);
  assert.doesNotMatch(decodeURIComponent(mixed.call[2]), /Press/);
  assert.deepEqual(await romanize(() => assert.fail('nothing to ask'), ['OK']), ['']);
});
