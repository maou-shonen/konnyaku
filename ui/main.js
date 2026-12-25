import { LANGS, detect, engines, look, others, ready, romanize, speechUrls } from './engines.js';
import { paragraphs, tag, untag } from './layout.js';

const { invoke } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);
const post = (url, headers, body) => invoke('http_post', { url, headers, body });
const MODELS = {
  small: { name: 'PP-OCRv6 小型', about: '速度快，平常用這個就好。', quality: '良好', size: '31 MB' },
  medium: { name: 'PP-OCRv6 中型', about: '較慢。字太小、模糊或花俏時比較準。', quality: '最好', size: '139 MB' },
};
const NAMES = { google: 'Google', deepl: 'DeepL', ai: 'AI' };

const saved = JSON.parse(localStorage.getItem('state') ?? '{}');
const settings = { zh: 'zh-TW', 'rate-zh': '1', 'rate-en': '1', 'rate-ja': '1', deeplKey: '', aiUrl: '', aiKey: '', aiModel: '', ocr: 'small', ...saved.settings };
const targets = { zh: 'en', en: 'zh', ja: 'zh', ...saved.targets }; // last target used, per source language
const SPLIT = { across: 2 / 3, down: 1 / 2 };
const split = { ...SPLIT, ...saved.split }; // the share of the picture, and of the text above its translation
let engine = saved.engine ?? 'google'; // the fast engine; AI only runs when asked
const inWindows = {}; // the API keys that the Windows Credential Manager holds, as undefined: that leaves them out below
const save = () => localStorage.setItem('state', JSON.stringify({ settings: { ...settings, ...inWindows }, targets, engine, split }));
for (const name of ['deeplKey', 'aiKey']) {
  try {
    if (settings[name]) await invoke('save_key', { name, value: settings[name] }); // versions before 0.9.2 kept it in plain text here
    else settings[name] = await invoke('load_key', { name });
    inWindows[name] = undefined;
  } catch { /* a key that could not be moved stays where it was until the next start */ }
}
save();

const TEXT_HINT = $('source').placeholder;
let manual = 'auto';
let shown = engine;
let run = 0;
let timer;
let marks = {}; // how each engine did in the last translation: busy, ok or bad
let result = ''; // the translation on screen, without the paragraph numbers
let parts = []; // what was read from the picture: { text, box, out }, numbered from 1 on the page

const from = () => (manual === 'auto' ? detect($('source').value) : manual);

function render() {
  const text = $('source').value;
  const lang = from();
  for (const b of $('from').children) b.ariaPressed = b.dataset.lang === manual;
  $('from').children[0].textContent = manual === 'auto' && text.trim() ? `自動：${LANGS[lang]}` : '自動';
  $('to').replaceChildren(...others(lang).map((l) => {
    const b = document.createElement('button');
    b.textContent = LANGS[l];
    b.dataset.lang = l;
    b.ariaPressed = l === targets[lang];
    return b;
  }));
  for (const b of $('mode').children) b.ariaPressed = b.dataset.mode === mode;
  for (const b of $('engine').children) {
    b.ariaPressed = b.dataset.engine === shown;
    const mark = marks[b.dataset.engine] ?? '';
    if ((b.dataset.state ?? '') !== mark) setState(b, mark);
  }
  $('source').lang = lang;
  $('speak-source').disabled = !text.trim();
  $('clear').disabled = !text.trim() && (mode === 'text' || $('shot').hidden);
  $('ai-look').disabled = $('shot').hidden || looking;
  $('speak-result').disabled = $('copy').disabled = !result;
  $('count').textContent = text ? `${[...text].length} 字` : '';
}

const audio = new Audio();
let queue = [];
let speaking = null; // the button whose text is being read

function setState(button, state) {
  if (state) button.dataset.state = state;
  else delete button.dataset.state;
}

function face(button, icon, text, state = '') {
  button.home ??= [button.dataset.icon, button.textContent];
  clearTimeout(button.back);
  button.dataset.icon = icon;
  button.textContent = text;
  setState(button, state);
}
const restore = (button) => button.home && face(button, ...button.home);

// Says on the button itself how its action went, then gives it back its own face.
function report(button, ok, text) {
  face(button, ok ? '\uE73E' : '\uE711', text, ok ? 'ok' : 'bad');
  button.back = setTimeout(restore, ok ? 1600 : 4000, button);
}

// Shows or, without text, removes the loading window of a panel.
function loading(id, text = '') {
  if ($(id).textContent !== text) $(id).replaceChildren(...(text ? [Object.assign(document.createElement('span'), { textContent: text })] : []));
}

function stopSpeaking() {
  audio.pause();
  queue = [];
  if (speaking) restore(speaking);
  speaking = null;
}

function speakNext() {
  if (!queue.length) return stopSpeaking();
  audio.src = queue.shift();
  audio.play().catch(() => {}); // failures arrive as an error event; being stopped is not one
}

function speak(button, text, lang) {
  const again = speaking === button;
  stopSpeaking();
  if (again) return;
  queue = speechUrls(text, lang);
  audio.defaultPlaybackRate = settings[`rate-${lang.slice(0, 2)}`]; // loading a new src resets playbackRate to this
  speaking = button;
  face(button, '', '載入中…', 'busy');
  speakNext();
}

function showResult(text) {
  result = text;
  const numbered = mode === 'picture' ? parts.map(({ out }, i) => [i + 1, out]).filter(([, out]) => out) : [];
  if (!numbered.length) {
    $('result').textContent = text;
    return;
  }
  $('result').replaceChildren(...numbered.map(([n, out]) => {
    const row = Object.assign(document.createElement('div'), { className: 'part', textContent: out });
    row.dataset.n = n;
    row.classList.toggle('on', $('parts').children[n - 1].classList.contains('on'));
    return row;
  }));
}

// Splits a translation back into its paragraphs; null if that cannot be done reliably.
async function match(text, texts, use, job) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === texts.length) return lines;
  if (use === 'ai') return null; // asking again could cost money
  try {
    return untag(await engines[use](post, { ...job, text: tag(texts) }), texts.length);
  } catch {
    return null;
  }
}

let romaji = { text: '', lines: [] }; // the last reading, so changing engine or side does not ask for it again
let romajiRun = 0;

// Shows how the Japanese side is read: below each paragraph of a picture, otherwise below the text.
async function showRomaji() {
  const id = ++romajiRun;
  const side = from() === 'ja' ? 'source' : result && $('result').lang === 'ja' ? 'result' : '';
  const own = (row) => parts[row.dataset.n - 1][side === 'source' ? 'text' : 'out'].trim();
  const rows = side && mode === 'picture' ? [...$(side === 'source' ? 'parts' : 'result').querySelectorAll('.part')].filter(own) : [];
  const whole = { source: $('source').value, result }[side] ?? '';
  const texts = rows.length ? rows.map(own) : whole.split('\n').map((l) => l.trim()).filter(Boolean);
  const text = texts.join('\n');
  let lines = text ? romaji.lines : [];
  if (text && text !== romaji.text) {
    try {
      lines = await romanize(post, texts);
      romaji = { text, lines };
    } catch {
      lines = ['讀音載入失敗'];
    }
    if (id !== romajiRun) return; // a newer translation took over
  }
  for (const old of document.querySelectorAll('.part .romaji')) old.remove();
  const below = rows.length === lines.length;
  if (below) rows.forEach((row, i) => lines[i] && row.append(Object.assign(document.createElement('small'), { className: 'romaji', textContent: lines[i] })));
  for (const s of ['source', 'result']) $(`${s}-romaji`).textContent = s === side && !below ? lines.filter(Boolean).join('\n') : '';
}

async function translate(use = engine) {
  stopSpeaking();
  clearTimeout(timer);
  const id = ++run;
  const filled = mode === 'picture' ? parts.filter((p) => p.text.trim()) : [];
  const texts = filled.map((p) => p.text.trim());
  const text = texts.join('\n') || $('source').value.trim();
  shown = use;
  render();
  $('note').textContent = '';
  if (!text) {
    showResult('');
    marks = {};
    render();
    loading('translating');
    showRomaji();
    return;
  }
  const job = { text, from: from(), to: targets[from()], settings: { ...settings } };
  marks = { [use]: 'busy' };
  render();
  loading('translating', `${NAMES[use]} 翻譯中…`);
  const done = {};
  let output = '', note = '';
  try {
    output = await engines[use](post, job);
  } catch (error) {
    note = `${NAMES[use]} 失敗：${error.message ?? error}`;
    done[use] = 'bad';
    const backup = { google: 'deepl', deepl: 'google' }[use];
    if (backup && ready(backup, settings) && id === run) {
      marks = { ...done, [backup]: 'busy' };
      render();
      loading('translating', `${NAMES[use]} 失敗，改用 ${NAMES[backup]}…`);
      try {
        output = await engines[backup](post, job);
        note += `。這次改用 ${NAMES[backup]}`;
        use = backup;
      } catch { // the first error is the useful one
        done[backup] = 'bad';
      }
    }
  }
  const matched = output && texts.length ? await match(output, texts, use, job) : null;
  if (id !== run) return; // a newer request took over
  loading('translating');
  if (output) done[use] = 'ok';
  marks = done;
  shown = use;
  for (const p of parts) if (mode === 'picture') p.out = '';
  matched?.forEach((out, i) => { filled[i].out = out; });
  showResult(matched ? matched.join('\n') : output);
  $('result').lang = job.to === 'zh' ? settings.zh : job.to;
  $('note').textContent = note;
  render();
  showRomaji();
}

// The text and picture sides each keep their own words and translation.
let mode = 'text';
let looking = false; // an AI request for the picture is running
const kept = { text: {}, picture: {} };

function switchTo(next) {
  if (next === mode) return;
  stopSpeaking();
  clearTimeout(timer);
  const busy = $('translating').textContent !== '';
  run++; // drop a translation still on its way
  loading('translating');
  kept[mode] = {
    source: $('source').value, manual, shown, result: busy ? '' : result, lang: $('result').lang, note: $('note').textContent, marks: busy ? {} : marks,
  };
  mode = next;
  const now = { source: '', manual: 'auto', shown: engine, result: '', lang: '', note: '', marks: {}, ...kept[mode] };
  ({ manual, shown, marks } = now);
  $('source').value = now.source;
  $('source').placeholder = mode === 'text' ? TEXT_HINT : '認出的文字會出現在這裡，可以直接修改';
  showResult(now.result);
  $('result').lang = now.lang;
  $('note').textContent = now.note;
  document.body.classList.toggle('picture', mode === 'picture');
  for (const side of ['source', 'result']) $(`${side}-romaji`).textContent = '';
  if (now.source.trim() && !now.result && !now.note) return void translate();
  render();
  showRomaji();
}

// Shows what was read: numbered areas on the picture and one editable box per paragraph.
function setParts(list) {
  parts = list.map((p) => ({ out: '', ...p }));
  document.body.classList.toggle('parts', parts.length > 0);
  $('parts').replaceChildren(...parts.map(({ text }, i) => {
    const row = Object.assign(document.createElement('div'), { className: 'part' });
    row.dataset.n = i + 1;
    row.append(Object.assign(document.createElement('textarea'), { value: text, rows: 1, spellcheck: false, ariaLabel: `原文第 ${i + 1} 段` }));
    return row;
  }));
  for (const old of $('frame').querySelectorAll('.area')) old.remove();
  const { naturalWidth: w, naturalHeight: h } = $('shot');
  $('frame').append(...parts.flatMap(({ box }, i) => {
    if (!box) return [];
    const area = Object.assign(document.createElement('button'), { className: 'area', ariaLabel: `第 ${i + 1} 段` });
    area.dataset.n = i + 1;
    Object.assign(area.style, { left: `${box.x / w * 100}%`, top: `${box.y / h * 100}%`, width: `${box.w / w * 100}%`, height: `${box.h / h * 100}%` });
    return [area];
  }));
  if (mode === 'picture') $('source').value = joined();
}

const joined = () => parts.map((p) => p.text).join('\n');

// Lights up paragraph n on the picture, in the source and in the translation.
function light(n) {
  for (const el of document.querySelectorAll('[data-n]')) {
    el.classList.toggle('on', el.dataset.n === n);
    if (el.dataset.n === n) el.scrollIntoView({ block: 'nearest' });
  }
}

function pictureData() {
  const canvas = document.createElement('canvas');
  canvas.width = $('shot').naturalWidth;
  canvas.height = $('shot').naturalHeight;
  canvas.getContext('2d').drawImage($('shot'), 0, 0);
  return canvas.toDataURL('image/png');
}

// Only on request: it sends the picture out and may cost money. The text already there stays until the AI answers.
async function lookWithAi() {
  if (!ready('ai', settings)) return openSettings('ai');
  const id = startReading('AI 看圖中…');
  looking = true;
  face($('ai-look'), '', '看圖中…', 'busy');
  $('note').textContent = '';
  render();
  let read = [], note = '';
  try {
    const text = await look(post, pictureData(), settings);
    read = text.split('\n').filter((l) => l.trim()).map((l) => ({ text: l.trim() })); // the AI does not tell where
    if (!read.length) note = 'AI 在圖片裡找不到文字';
  } catch (error) {
    note = `AI 看圖失敗：${error.message ?? error}`;
  }
  if (id !== reading) return; // cleared, or a newer picture took over
  startReading();
  report($('ai-look'), read.length > 0, read.length ? '已認出' : note.includes('失敗') ? '看圖失敗' : '沒有文字');
  render();
  await showReading(read, note);
}

// Puts what was read on the picture side, also when the user has moved to the text side meanwhile.
async function showReading(read, note) {
  if (read.length) setParts(read);
  if (mode !== 'picture') {
    kept.picture = read.length ? { source: joined() } : { ...kept.picture, note };
    return;
  }
  if (read.length) {
    manual = 'auto';
    await translate();
  }
  if (note) $('note').textContent = note;
}

let installed = await invoke('models');
let reading = 0;
const model = () => (installed.includes(settings.ocr) ? settings.ocr : installed[0]);

// Every reading replaces the one before it; without text there is only something to stop.
function startReading(text) {
  if (looking) restore($('ai-look'));
  looking = false;
  loading('reading', text);
  return ++reading;
}

async function takePicture(load) {
  switchTo('picture');
  const id = startReading('載入圖片中…');
  render();
  try {
    await load?.();
    await showPicture();
  } catch (error) {
    if (id !== reading) return;
    startReading();
    $('note').textContent = `圖片載入失敗：${error.message ?? error}`;
    return;
  }
  if (id === reading) await readPicture();
}

async function showPicture() {
  const url = URL.createObjectURL(new Blob([await invoke('picture')]));
  URL.revokeObjectURL($('shot').src);
  $('shot').src = url;
  await $('shot').decode();
  $('frame').style.setProperty('--w', $('shot').naturalWidth);
  $('frame').style.setProperty('--h', $('shot').naturalHeight);
  $('shot').hidden = false;
}

async function readPicture() {
  const id = startReading('認字中…');
  switchTo('picture');
  setParts([]);
  manual = 'auto';
  translate();
  if (!model()) {
    startReading();
    $('note').textContent = '先下載一個認字模型，就會自動認出圖片裡的文字';
    return openModels();
  }
  let read = [], note = '';
  try {
    read = paragraphs(await invoke('read_picture', { name: model() }));
    if (!read.length) note = '圖片裡找不到文字';
  } catch (error) {
    note = `認字失敗：${error}`;
  }
  if (id !== reading) return; // cleared, or a newer picture took over
  startReading();
  await showReading(read, note);
}

const downloading = {}; // percent, per model
const failed = new Set(); // models whose last download failed
function button(text, icon, className, onclick) {
  const b = Object.assign(document.createElement('button'), { textContent: text, className, onclick });
  if (icon) b.dataset.icon = icon;
  return b;
}

function listModels() {
  $('model-list').replaceChildren(...Object.entries(MODELS).map(([id, { name, about, quality, size }]) => {
    const row = document.createElement('li');
    const title = document.createElement('div');
    title.append(name, Object.assign(document.createElement('small'), { textContent: about }));
    const cell = (className, text) => Object.assign(document.createElement('span'), { className, textContent: text });
    const actions = cell('do', '');
    const current = id === model();
    row.classList.toggle('current', current);
    if (id in downloading) {
      const bar = Object.assign(button(`下載中 ${downloading[id]}%`, '', 'outline progress'), { disabled: true });
      bar.dataset.state = 'busy';
      bar.style.setProperty('--done', `${downloading[id]}%`);
      actions.append(bar);
    } else if (!installed.includes(id)) {
      const get = failed.has(id) ? button('失敗，重試', '\uE72C', 'outline', () => download(id)) : button('下載', '\uE896', 'outline', () => download(id));
      if (failed.has(id)) get.dataset.state = 'bad';
      actions.append(get);
    } else {
      const remove = button('', '\uE74D', 'plain', () => removeModel(id));
      remove.ariaLabel = remove.title = `刪除 ${name}`;
      actions.append(remove, current ? cell('', '✓ 使用中') : button('使用', '', 'outline', () => useModel(id)));
    }
    row.append(title, cell('', quality), cell('size', size), actions);
    return row;
  }));
}

function useModel(id) {
  settings.ocr = id;
  save();
  listModels();
  if (!$('shot').hidden) readPicture();
}

// The button that opens the list also tells, for when the list is closed.
function showProgress() {
  face($('open-models'), '', `下載中 ${Math.min(...Object.values(downloading))}%`, 'busy');
  if ($('models').open) listModels();
}

function tellModels(ok, text) {
  $('models-note').textContent = text;
  $('models-note').classList.toggle('ok', ok);
}

async function download(id) {
  downloading[id] = 0;
  failed.delete(id);
  tellModels(true, '');
  listModels();
  showProgress();
  let problem = '';
  try {
    await invoke('download_model', { name: id });
  } catch (error) {
    problem = String(error);
    failed.add(id);
  }
  delete downloading[id];
  if (Object.keys(downloading).length) showProgress();
  else report($('open-models'), !problem, problem ? '下載失敗' : '已下載');
  installed = await invoke('models');
  if (installed.includes(id)) useModel(id);
  else listModels();
  tellModels(!problem, problem || `${MODELS[id].name} 下載好了，正在使用`);
}

async function removeModel(id) {
  try {
    await invoke('delete_model', { name: id });
    tellModels(true, `已刪除 ${MODELS[id].name}`);
  } catch (error) {
    tellModels(false, `刪除失敗：${error}`);
  }
  installed = await invoke('models');
  listModels();
}

function openModels() {
  tellModels(true, '');
  listModels();
  if (!$('models').open) $('models').showModal();
}

function setTarget(lang) {
  targets[from()] = lang;
  save();
  translate();
}

function pickEngine(name) {
  if (!ready(name, settings)) return openSettings(name);
  if (name !== 'ai') { engine = name; save(); }
  translate(name);
}

function showRates() {
  for (const slider of $('settings').querySelectorAll('[type=range]')) {
    slider.nextElementSibling.textContent = `${Number(slider.value).toFixed(2)} 倍`;
  }
}

function openSettings(missing) {
  $('settings-note').textContent = missing ? `${NAMES[missing]} 還不能用，先填好${missing === 'ai' ? '網址和模型' : '金鑰'}再儲存` : '';
  for (const field of $('settings').querySelectorAll('[name]')) field.value = settings[field.name];
  showRates();
  $('settings').returnValue = '';
  $('settings').showModal();
  if (missing) $('settings').querySelector(missing === 'ai' ? '[name=aiUrl]' : '[name=deeplKey]').focus();
}

// A paragraph has to stay on one line, or it could no longer be matched with its translation.
$('parts').addEventListener('input', ({ target, isComposing }) => {
  if (!isComposing && target.value.includes('\n')) target.value = target.value.replace(/\s*\n\s*/g, ' ');
  parts[target.parentElement.dataset.n - 1].text = target.value;
  $('source').value = joined();
});
$('parts').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) e.preventDefault();
});
$('parts').addEventListener('focusin', (e) => light(e.target.parentElement.dataset.n));
for (const box of [$('frame'), $('result')]) {
  box.addEventListener('click', (e) => {
    const n = e.target.closest('[data-n]')?.dataset.n;
    if (n) light(n);
  });
}
for (const box of [$('source'), $('parts')]) {
  box.addEventListener('input', (e) => {
    render();
    clearTimeout(timer);
    if (!e.isComposing) timer = setTimeout(translate, 600);
  });
  box.addEventListener('compositionend', () => {
    clearTimeout(timer);
    timer = setTimeout(translate, 600);
  });
  box.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey) { // Shift+Tab still leaves the box
      e.preventDefault();
      setTarget(others(from()).find((l) => l !== targets[from()]));
    } else if (e.key === 'Enter' && e.ctrlKey) {
      e.preventDefault();
      pickEngine('ai');
    }
  });
}
$('from').addEventListener('click', (e) => {
  if (!e.target.dataset.lang) return;
  manual = e.target.dataset.lang;
  translate();
});
$('to').addEventListener('click', (e) => e.target.dataset.lang && setTarget(e.target.dataset.lang));
$('engine').addEventListener('click', (e) => e.target.dataset.engine && pickEngine(e.target.dataset.engine));
$('clear').addEventListener('click', () => {
  if (mode === 'picture') {
    startReading();
    $('shot').hidden = true;
    setParts([]);
  }
  $('source').value = '';
  manual = 'auto';
  translate();
  $('source').focus();
});
$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(result);
    report($('copy'), true, '已複製');
  } catch {
    report($('copy'), false, '複製失敗');
  }
});
audio.addEventListener('ended', speakNext);
audio.addEventListener('playing', () => speaking && face(speaking, '\uEE95', '停止'));
audio.addEventListener('error', () => {
  const button = speaking;
  stopSpeaking();
  if (button) report(button, false, '朗讀失敗');
  $('note').textContent = '朗讀失敗：連不上 Google 或請求太頻繁';
});
$('speak-source').addEventListener('click', () =>
  speak($('speak-source'), $('source').value, from() === 'zh' ? settings.zh : from()));
$('speak-result').addEventListener('click', () =>
  speak($('speak-result'), result, $('result').lang));
$('open-settings').addEventListener('click', () => openSettings());
$('ai-look').addEventListener('click', lookWithAi);
$('open-models').addEventListener('click', openModels);
$('mode').addEventListener('click', (e) => e.target.dataset.mode && switchTo(e.target.dataset.mode));
document.addEventListener('paste', async (e) => {
  const file = [...e.clipboardData.files].find((f) => f.type.startsWith('image/'));
  if (!file) return;
  e.preventDefault();
  await takePicture(async () => invoke('load_picture', new Uint8Array(await file.arrayBuffer())));
});

function setSplit(bar, share) {
  split[bar.id] = Math.min(.9, Math.max(.1, share)); // the page itself keeps every panel usable
  document.body.style.setProperty(`--${bar.id}`, `${split[bar.id] / (1 - split[bar.id])}fr`);
  bar.ariaValueNow = Math.round(split[bar.id] * 100);
}
for (const bar of document.querySelectorAll('.split')) {
  const [low, high, at] = bar.id === 'across' ? ['left', 'right', 'clientX'] : ['top', 'bottom', 'clientY'];
  const moveTo = (place) => {
    const start = bar.previousElementSibling.getBoundingClientRect()[low];
    setSplit(bar, (place - start) / (bar.nextElementSibling.getBoundingClientRect()[high] - start));
  };
  setSplit(bar, split[bar.id]);
  bar.addEventListener('mousedown', (e) => e.preventDefault()); // or it would select text, and the next drag would move that text
  bar.addEventListener('pointerdown', (e) => e.button === 0 && bar.setPointerCapture(e.pointerId));
  bar.addEventListener('pointermove', (e) => bar.hasPointerCapture(e.pointerId) && moveTo(e[at]));
  bar.addEventListener('lostpointercapture', save);
  bar.addEventListener('dblclick', () => { setSplit(bar, SPLIT[bar.id]); save(); });
  bar.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -20, ArrowUp: -20, ArrowRight: 20, ArrowDown: 20 }[e.key];
    if (!step) return;
    e.preventDefault();
    const box = bar.getBoundingClientRect();
    moveTo((box[low] + box[high]) / 2 + step);
    save();
  });
}
$('settings').addEventListener('input', showRates);
$('settings').addEventListener('close', async () => {
  if ($('settings').returnValue !== 'save') return;
  let problem = '';
  for (const { name, value } of $('settings').querySelectorAll('[name]')) {
    const next = value.trim();
    if (next !== settings[name] && name.endsWith('Key')) {
      try {
        await invoke('save_key', { name, value: next });
      } catch (error) {
        problem = `金鑰沒有存進 Windows，關掉程式後要重新填：${error}`;
      }
      inWindows[name] = undefined; // never in plain text, even if Windows refused it
    }
    settings[name] = next;
  }
  save();
  report($('open-settings'), !problem, problem ? '金鑰沒存好' : '已儲存');
  await translate();
  if (problem) $('note').textContent = problem;
});

// New versions are offered, never installed unasked: Windows closes the program to replace it.
let update = null;
async function findUpdate() {
  update = await window.__TAURI__.updater.check() ?? update;
  if (!update || $('update').dataset.state) return;
  $('update').home = ['\uE896', `更新到 ${update.version}`];
  restore($('update'));
  $('update').hidden = false;
}

$('update').addEventListener('click', async () => {
  if (!update || $('update').dataset.state === 'busy') return;
  let total = 0, done = 0;
  face($('update'), '', '下載中 0%', 'busy');
  $('note').textContent = '';
  try {
    localStorage.setItem('updating', update.version);
    await update.downloadAndInstall(({ event, data }) => {
      if (event === 'Started') total = data.contentLength;
      if (event === 'Progress') done += data.chunkLength;
      face($('update'), '', event === 'Finished' ? '安裝中…' : total ? `下載中 ${Math.floor(done / total * 100)}%` : '下載中…', 'busy');
    });
  } catch (error) {
    localStorage.removeItem('updating');
    report($('update'), false, '更新失敗');
    $('note').textContent = `更新失敗：${error.message ?? error}`;
  }
});
$('check-update').addEventListener('click', async () => {
  face($('check-update'), '', '檢查中…', 'busy');
  $('settings-note').textContent = '';
  try {
    await findUpdate();
    report($('check-update'), true, update ? `有新版 ${update.version}，關掉設定後按右上角更新` : '已經是最新版');
  } catch (error) {
    report($('check-update'), false, '檢查失敗');
    $('settings-note').textContent = `檢查更新失敗：${error.message ?? error}`;
  }
});

window.__TAURI__.event.listen('closed', stopSpeaking);
window.__TAURI__.event.listen('model-progress', ({ payload: [id, percent] }) => {
  downloading[id] = percent;
  showProgress();
});
window.__TAURI__.event.listen('snip-failed', ({ payload }) => {
  switchTo('picture');
  $('note').textContent = `截圖失敗：${payload}`;
});
function closeDialogs() {
  if ($('settings').open) $('settings').close('');
  if ($('models').open) $('models').close();
}
window.__TAURI__.event.listen('snipped', () => {
  closeDialogs();
  takePicture();
});
window.__TAURI__.event.listen('copied', ({ payload }) => {
  closeDialogs();
  switchTo('text');
  $('source').value = payload;
  manual = 'auto';
  $('source').focus();
  $('source').setSelectionRange(0, 0);
  $('source').scrollTop = 0;
  translate();
});

if (await invoke('snip_key_taken')) {
  document.querySelector('figcaption').textContent = 'Ctrl+Alt+C 被其他程式佔用了。可以用 Win+Shift+S 截圖，再到這裡按 Ctrl+V 貼上';
}
render();

const version = await window.__TAURI__.app.getVersion();
$('version').textContent = `版本 ${version}`;
const updating = localStorage.getItem('updating');
if (updating) { // the installer has just started the program again, possibly hidden in the tray
  localStorage.removeItem('updating');
  const own = window.__TAURI__.window.getCurrentWindow();
  await own.show();
  await own.setFocus();
  if (updating === version) {
    face($('update'), '\uE73E', `已更新到 ${version}`, 'ok');
    $('update').hidden = false;
    setTimeout(() => { $('update').hidden = true; setState($('update'), ''); }, 8000);
  } else {
    $('note').textContent = `更新沒有完成，目前還是 ${version}`;
  }
}
const quietly = () => findUpdate().catch(() => {}); // offline is normal here; the button in the settings does tell
quietly();
setInterval(quietly, 3600_000);
