// Translates the main article of a page (or an O'Reilly book chapter) block
// by block, shows each translation under its original, and reads the
// translations aloud with Azure Speech. A page already in the target language
// is read as it is. Runs on learning.oreilly.com and weread.qq.com always, and
// on other sites when started from the popup or turned on for the site.

// Article bodies of sites we know, most specific first.
const SITE_ROOTS = ['#sbo-rt-content', 'div.chapter', '[data-type="chapter"]', '#book-content'];
const BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,dt,dd,figcaption,blockquote,th,td';
// Children whose text belongs to a block of their own.
const NESTED = `${BLOCKS},ul,ol,dl,table,pre,div,section,aside,figure`;
// Never translated or read: code listings, our own nodes, other translators'
// output. Inline code (O'Reilly marks it translate="no") is kept, see ownText.
const SKIP = 'pre,script,style,button,.air-tr,.ait-translation,[class*="immersive-translate"]';
// Page furniture that can sit inside an article on other sites.
const FURNITURE = 'nav,footer,form,menu,noscript,template,[role="navigation"],[aria-hidden="true"]';
const INLINE_CODE = 'code,kbd,samp,tt';
// An article needs at least this much paragraph text.
const MIN_ARTICLE_CHARS = 300;
const BATCH_COUNT = 20;
const BATCH_CHARS = 3000;
const MAX_BATCHES = 3; // translation requests in flight
const AHEAD = 2; // voice clips prepared ahead of the one playing
const MAX_CLIPS = 30;
const CACHE_CHAPTERS = 30;
// Changing these needs new translations; changing these others, new clips.
const RESET_KEYS = ['provider', 'baseUrl', 'apiKey', 'model', 'targetLang'];
const REVOICE_KEYS = ['speechRate', 'voiceByLang', 'azureRegion', 'azureKey', 'azureEndpoint'];

let settings = null;
let translateOn = false; // stays on across chapters until turned off
// { key, roots, size, ready, loaded, lang, sameLang, units: [{ el, text, node }] }
let chapter = null;
let gen = 0; // bumped per chapter, so late replies for an old one are dropped
let memory = new Map(); // original text -> translation, this chapter
let pending = new Map(); // original text -> batch promise
let active = 0;
let error = '';
let saveTimer = null;

// { i, paused, port, clip }: port is the side panel playing it; clip times the
// block's audio, see clipProgress.
let reading = null;
let readGen = 0;
let audioCtx = null;
let source = null;
let highlighted = null;
let sideClip = null; // { id, done }: the clip a side panel is playing
const clips = new Map(); // translation -> Promise<ArrayBuffer> (MP3)

const panel = createPanel();
let barPos = null; // where the bar was dragged to on this site, see placeBar
const siteRoot = () => SITE_ROOTS.map((s) => document.querySelector(s)).find(Boolean);
const weread = location.hostname === 'weread.qq.com';
const generic = !weread && !siteRoot() && location.hostname !== 'learning.oreilly.com';
let article = null; // found on this URL: { key, root }
let pane = null; // WeRead chapter text: { html, hash, title, host, root }
const sidePorts = new Set(); // open side panels showing this tab
const sideTabs = new Map(); // side panel port -> the panel's tab: 'text' | 'guide'
let sideSent = ''; // what the side panels last got of the chapter

const ready = init();

async function init() {
  settings = await getSettings();
  translateOn = settings.autoTranslate;
  tick();
  setInterval(tick, 1000);
}

// ---------- chapter tracking ----------

// Many sites (O'Reilly's reader among them) are single-page apps: the page
// changes without a load, and the article body may be re-rendered any time.
function tick() {
  if (weread) {
    // Once reading that went on into the next chapter stops, the book's own
    // chapter shows again.
    if (wereadAhead && !reading && !(carryOn && Date.now() < carryOn.until)) wereadStayHere();
    showChapterText(wereadChapter());
    if (reading) markOnPage(); // retries a page turn that didn't happen
  }
  // Once the chapter it belongs to is known.
  if (weread) queueMicrotask(() => drawPagePlays());
  // A WeRead chapter is known by its text: the address changes before or
  // after it, or not at all when reading goes on into the next chapter.
  const key = pane ? `${location.origin}/weread#${pane.hash}` : location.href.replace(/#.*/, '');
  const roots = findRoots(key);
  if (!roots.length) {
    if (chapter) leaveChapter();
    return update();
  }
  if (chapter?.key !== key) return enterChapter(roots, key);
  const changed = roots.length !== chapter.roots.length || roots.some((r, i) => r !== chapter.roots[i]);
  if (changed || chapter.size !== countBlocks(roots) || chapter.units.some((u) => !u.el.isConnected)) {
    rescan(roots);
  } else {
    renderAll(); // puts back translations the page removed
  }
  if (picking) drawPicker();
}

// The sections to translate, in page order: those the site rule includes
// (if they are on this page), else or also the automatically found article,
// minus those the rule excludes.
function findRoots(key) {
  const rule = ruleFor(settings.siteRules, location);
  const roots = (rule?.include || []).flatMap(queryAll);
  if (!roots.length || rule.keepAuto) {
    const auto = autoRoot(key);
    if (auto) roots.push(auto);
  }
  const kept = [...new Set(roots)].filter((r) => !isExcluded(r, rule));
  return kept
    .filter((r) => !kept.some((o) => o !== r && o.contains(r)))
    .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
}

// Known sites are looked up every time (cheap); other pages are searched
// once per URL, and again only if the article found is taken off the page.
function autoRoot(key) {
  if (weread) return pane?.root || null;
  if (!generic) return siteRoot();
  if (article?.key !== key || !article.root?.isConnected) article = { key, root: detectArticle() };
  return article.root;
}

function countBlocks(roots) {
  return roots.reduce((n, r) => n + r.querySelectorAll(BLOCKS).length, 0);
}

// Selectors come from the user, so a bad one must not break anything.
function queryAll(selector) {
  try {
    return [...document.querySelectorAll(selector)];
  } catch {
    return [];
  }
}

function matches(el, selector) {
  try {
    return el.matches(selector);
  } catch {
    return false;
  }
}

function isExcluded(el, rule) {
  return !!rule?.exclude?.some((s) => {
    try {
      return !!el.closest(s);
    } catch {
      return false;
    }
  });
}

// Like reader modes do: each paragraph's text counts for its parent and, half,
// for its grandparent, and the element with the most wins. An enclosing
// <article> or <main> that adds little else is used instead, so the headline
// and lists around the paragraphs come along.
function detectArticle() {
  const scores = new Map();
  const add = (el, n) => el && el !== document.body && scores.set(el, (scores.get(el) || 0) + n);
  for (const p of document.body.querySelectorAll('p, pre')) {
    if (p.closest(`${FURNITURE},.air-panel`)) continue;
    const length = p.textContent.trim().length;
    if (length < 25) continue;
    add(p.parentElement, length);
    add(p.parentElement?.parentElement, length / 2);
  }
  let best = null;
  let bestScore = 0;
  for (const [el, score] of scores) {
    if (score > bestScore) [best, bestScore] = [el, score];
  }
  if (!best || bestScore < MIN_ARTICLE_CHARS) return null;
  const outer = best.closest('article, main, [role="main"]');
  if (outer && outer !== best && outer.textContent.length < best.textContent.length * 1.6) return outer;
  return best;
}

async function enterChapter(roots, key) {
  leaveChapter();
  const g = gen;
  let loaded;
  chapter = { key, roots, size: 0, ready: false, loaded: new Promise((r) => (loaded = r)), lang: '', sameLang: false, units: [] };
  rescan(roots);
  update();
  const [saved] = await Promise.all([loadCache(key), checkLanguage()]);
  loaded();
  if (g !== gen) return;
  for (const [text, tr] of Object.entries(saved)) if (!memory.has(text)) memory.set(text, tr);
  fillUntranslated();
  chapter.ready = true;
  renderAll();
  pump();
  update();
  if (carryOn && Date.now() < carryOn.until) {
    chapter.carried = true;
    play(0, carryOn.port);
  }
  carryOn = null;
}

// A page already in the target language is read as it is, untranslated.
// Until there is enough text to tell, the page is translated.
async function checkLanguage() {
  const c = chapter;
  if (!c || c.lang || c.checking) return;
  const sample = c.units.map((u) => u.text.replace(/`[^`]+`/g, '')).join('\n').slice(0, 4000);
  if (sample.replace(/\s/g, '').length < 100) return;
  c.checking = true;
  const lang = await send('detect', { text: sample }).catch(() => '');
  c.checking = false;
  if (chapter !== c || !lang) return;
  c.lang = lang;
  c.sameLang = isTargetLanguage(lang, settings.targetLang);
  if (!c.sameLang || !c.ready) return;
  error = '';
  fillUntranslated();
  renderAll();
  update();
}

// Blocks read as they are: those that are only code, and every block of a
// page already in the target language.
function fillUntranslated() {
  for (const u of chapter.units) {
    if (chapter.sameLang || (isCodeOnly(u.text) && !memory.has(u.text))) memory.set(u.text, u.text);
  }
}

function leaveChapter() {
  stopReading();
  if (saveTimer) saveCache();
  chapter?.units.forEach((u) => u.node?.remove());
  chapter = null;
  gen++;
  memory = new Map();
  pending = new Map();
  active = 0;
  error = '';
}

function rescan(roots) {
  const current = reading && chapter.units[reading.i]?.text;
  const old = chapter.units;
  chapter.roots = roots;
  chapter.size = countBlocks(roots);
  chapter.units = scan(roots);
  // Blocks a new rule left out lose their translation.
  const kept = new Set(chapter.units.map((u) => u.el));
  for (const u of old) if (!kept.has(u.el)) u.node?.remove();
  fillUntranslated();
  if (chapter.ready) checkLanguage(); // pages that load their text late
  if (current) {
    const i = chapter.units.findIndex((u) => u.text === current);
    if (i >= 0) reading.i = i;
  }
  renderAll();
  pump(); // blocks new to this scan
  update();
}

// Page furniture is filtered only out of an automatically found article: a
// section the user picked is taken as it is.
function scan(roots) {
  const rule = ruleFor(settings.siteRules, location);
  const units = [];
  for (const root of roots) {
    const auto = generic && root === article?.root;
    const blocks = root.matches(BLOCKS) ? [root, ...root.querySelectorAll(BLOCKS)] : root.querySelectorAll(BLOCKS);
    for (const el of blocks) {
      if (el.closest(SKIP) || isExcluded(el, rule) || !el.getClientRects().length) continue;
      if (auto && (el.closest(FURNITURE) || mostlyLinks(el))) continue;
      const text = ownText(el);
      if (!/\p{L}/u.test(text)) continue;
      units.push({ el, text, node: el.querySelector(':scope > .air-tr') });
    }
  }
  return units;
}

// Short link lists inside articles are usually "related" or share links.
function mostlyLinks(el) {
  if (!el.matches('li, p')) return false;
  const text = el.textContent.trim().length;
  const links = [...el.querySelectorAll('a')].reduce((n, a) => n + a.textContent.trim().length, 0);
  return text < 120 && links > text * 0.8;
}

// The block's text without nested blocks (a list item's sub-list, say) and
// without anything in SKIP. Inline code is wrapped in backticks so the model
// keeps it as is and the display can show it as code again.
function ownText(el) {
  const clone = el.cloneNode(true);
  clone.querySelectorAll(`${NESTED},${SKIP}`).forEach((n) => n.remove());
  for (const code of clone.querySelectorAll(INLINE_CODE)) {
    const text = code.textContent;
    if (text.trim() && !text.includes('`') && !code.parentElement.closest(INLINE_CODE)) code.textContent = `\`${text}\``;
  }
  return clone.textContent.replace(/\s+/g, ' ').trim();
}

// Blocks that are only code, like a definition term `system`, need no
// translation: they are read as they are and show no translation under them.
function isCodeOnly(text) {
  return !/\p{L}/u.test(text.replace(/`[^`]+`/g, ''));
}

function spoken(tr) {
  return tr.replace(/`([^`]+)`/g, '$1');
}

// ---------- translation ----------

function setTranslate(on) {
  translateOn = on;
  error = '';
  if (on && !settings.apiKey && chapter?.ready && !chapter.sameLang) error = 'Add your AI key in the extension settings first.';
  if (!on) stopReading();
  renderAll();
  pump();
  update();
}

// Starts batches, nearest to where the reader is first.
function pump() {
  if (!chapter?.ready || !translateOn || error || (held() && !reading)) return;
  while (active < MAX_BATCHES) {
    const i = nextUntranslated();
    if (i < 0) break;
    active++;
    startBatch(i);
  }
  update();
}

function nextUntranslated() {
  const units = chapter.units;
  const from = reading ? reading.i : firstVisible();
  for (let k = 0; k < units.length; k++) {
    const i = (from + k) % units.length;
    if (!memory.has(units[i].text) && !pending.has(units[i].text)) return i;
  }
  return -1;
}

function startBatch(from) {
  const g = gen;
  const units = chapter.units;
  const texts = [];
  let chars = 0;
  let last = from;
  for (let i = from; i < units.length && texts.length < BATCH_COUNT; i++) {
    const text = units[i].text;
    if (memory.has(text) || pending.has(text)) break;
    if (texts.length && chars + text.length > BATCH_CHARS) break;
    if (!texts.includes(text)) texts.push(text);
    chars += text.length;
    last = i;
  }
  const job = send('translate', {
    texts,
    book: bookKey(),
    title: bookTitle(),
    chapter: units.find((u) => /^H\d$/.test(u.el.tagName))?.text || '',
    before: units.slice(Math.max(0, from - 3), from).map((u) => u.text),
    after: units.slice(last + 1, last + 3).map((u) => u.text),
  })
    .then((out) => {
      if (g !== gen || chapter.sameLang) return;
      texts.forEach((text, k) => memory.set(text, out[k]));
      saveSoon();
      renderAll();
    })
    .catch((err) => {
      if (g === gen) error = err.message;
    })
    .finally(() => {
      if (g !== gen) return;
      texts.forEach((text) => pending.delete(text));
      active--;
      pump();
      update();
    });
  texts.forEach((text) => pending.set(text, job));
}

async function ensureTranslated(text) {
  for (;;) {
    if (memory.has(text)) return memory.get(text);
    if (error) throw new Error(error);
    pump();
    // Its batch, or any batch: a finished one frees a slot for it.
    const job = pending.get(text) || pending.values().next().value;
    if (!job) throw new Error('Could not translate this paragraph.');
    await job;
  }
}

function bookTitle() {
  if (pane?.title) return pane.title;
  return document.querySelector('meta[property="og:book:title"], meta[property="og:title"]')?.content || document.title;
}

// Names are translated the same way across a book (a WeRead or O'Reilly
// book), or else across the page.
function bookKey() {
  if (weread) return `weread:${bookTitle()}`;
  const book = location.pathname.match(/^\/library\/view\/[^/]+\/[^/]+\//);
  if (location.hostname === 'learning.oreilly.com' && book) return `${location.origin}${book[0]}`;
  return location.href.replace(/#.*/, '');
}

function firstVisible() {
  const units = chapter?.units || [];
  // WeRead: the first block on the book pages.
  if (weread) {
    return shownRange(pageChars().map((c) => c.ch).join(''))?.first ?? 0;
  }
  const i = units.findIndex((u) => u.el.getBoundingClientRect().bottom > 100);
  return Math.max(0, i);
}

// ---------- display ----------

function renderAll() {
  chapter?.units.forEach(renderUnit);
}

// The translation goes inside the block, before any nested list or table.
function renderUnit(u) {
  const tr = translateOn && !chapter.sameLang && !isCodeOnly(u.text) ? memory.get(u.text) : '';
  if (!tr) {
    u.node?.remove();
    u.node = null;
    return;
  }
  if (u.node?.isConnected && u.node.dataset.tr === tr) return;
  u.node?.remove();
  const node = document.createElement('span');
  node.className = 'air-tr';
  node.setAttribute('translate', 'no');
  node.lang = langInfo(settings.targetLang).locale;
  node.dataset.tr = tr;
  const play = document.createElement('button');
  play.type = 'button';
  play.className = 'air-play';
  play.title = 'Read aloud from here';
  play.textContent = '▶';
  const text = document.createElement('span');
  for (const part of tr.split(/(`[^`]+`)/)) {
    if (!/^`[^`]+`$/.test(part)) text.append(part);
    else text.appendChild(document.createElement('code')).textContent = part.slice(1, -1);
  }
  node.append(play, text);
  const nested = [...u.el.children].find((c) => c.matches(NESTED));
  u.el.insertBefore(node, nested || null);
  u.node = node;
}

document.addEventListener(
  'click',
  (event) => {
    const button = event.target.closest?.('.air-play, .air-page-play');
    if (!button || !chapter) return;
    event.preventDefault();
    event.stopPropagation();
    const i = button.dataset.i ? Number(button.dataset.i) : chapter.units.findIndex((u) => u.node?.contains(button));
    if (i >= 0) play(i);
  },
  true,
);

function highlight(u) {
  if (highlighted !== u?.el) highlighted?.classList.remove('air-reading');
  highlighted = u?.el || null;
  if (weread) markOnPage();
  if (!highlighted) return;
  highlighted.classList.add('air-reading');
  follow(highlighted);
}

// Scrolls so the whole block, translation included, shows between the
// page's fixed header and footer bars.
function follow(el) {
  // WeRead's text is off screen; the side panel follows the voice itself.
  if (weread || !settings.followVoice || !el.isConnected) return;
  const r = el.getBoundingClientRect();
  const { top, bottom } = visibleArea(r);
  if (r.top >= top && r.bottom <= bottom) return;
  el.style.scrollMarginTop = `${top + 12}px`;
  el.style.scrollMarginBottom = `${innerHeight - bottom + 12}px`;
  el.scrollIntoView({ block: r.height > bottom - top - 24 ? 'start' : 'nearest', behavior: 'smooth' });
}

// The part of the window not covered by bars, found by probing what is on
// top at the block's horizontal middle, from each edge inwards.
function visibleArea(r) {
  const x = Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 2);
  const covered = (y) => {
    const hit = document.elementFromPoint(x, y);
    return !!hit && hit !== panel.host && !chapter.roots.some((root) => hit.contains(root) || root.contains(hit));
  };
  let top = 0;
  while (top < innerHeight / 3 && covered(top + 1)) top += 8;
  let bottom = innerHeight;
  while (bottom > (innerHeight * 2) / 3 && covered(bottom - 1)) bottom -= 8;
  return { top, bottom };
}

// ---------- reading aloud ----------

// port: the side panel the click came from, which then plays the sound.
function togglePlay(port = null) {
  if (!chapter) return;
  if (!reading) return play(firstVisible(), port);
  reading.paused = !reading.paused;
  const clip = reading.clip;
  if (clip && reading.paused) clip.pausedAt = performance.now();
  if (clip && !reading.paused && clip.pausedAt) {
    clip.pausedFor += performance.now() - clip.pausedAt;
    clip.pausedAt = 0;
  }
  if (reading.port) postSide(reading.port, { type: reading.paused ? 'audioPause' : 'audioResume' });
  else if (reading.paused) audioCtx?.suspend();
  else audioCtx?.resume();
  update();
}

async function play(from, port = null) {
  stopReading();
  // Created and resumed before any await, while the click still counts.
  if (!port) {
    audioCtx ||= new AudioContext();
    audioCtx.resume();
  }
  if (!translateOn) setTranslate(true);
  error = '';
  if (!settings.azureKey) {
    error = 'Add your Azure Speech key in the extension settings first.';
    return update();
  }
  pump();
  const g = ++readGen;
  followHeld = null;
  reading = { i: from, paused: false, port };
  update();
  try {
    // The language check decides whether the blocks need translating.
    await chapter.loaded;
    while (g === readGen && reading.i < chapter.units.length) {
      reading.clip = null;
      highlight(chapter.units[reading.i]);
      update();
      for (let k = 1; k <= AHEAD; k++) prepare(reading.i + k).catch(() => {});
      const data = await prepare(reading.i);
      if (g !== readGen) return;
      // Again now that the translation is in and the block is taller.
      follow(chapter.units[reading.i].el);
      if (data) {
        // Azure sends 48 kbit/s MP3: 6000 bytes a second.
        reading.clip = { duration: data.byteLength / 6000, started: performance.now(), pausedFor: 0, pausedAt: 0 };
        await playClip(data, g);
      }
      if (g !== readGen) return;
      reading.i++;
    }
    if (g !== readGen) return;
    if (weread && reading.i >= chapter.units.length) return nextChapter();
    stopReading();
  } catch (err) {
    if (g !== readGen) return;
    stopReading();
    error = err.message;
    update();
  }
}

function stopReading() {
  readGen++;
  if (reading?.port) postSide(reading.port, { type: 'audioStop' });
  sideClip?.done();
  sideClip = null;
  reading = null;
  try {
    source?.stop();
  } catch {}
  source = null;
  audioCtx?.resume();
  highlight(null);
  update();
}

// Resolves to the MP3 for unit i, or null when there is nothing to read.
async function prepare(i) {
  const u = chapter?.units[i];
  if (!u) return null;
  const tr = await ensureTranslated(u.text);
  const say = tr && spoken(tr).trim();
  if (!say) return null;
  if (!clips.has(say)) {
    const job = send('speak', { text: say }).then(({ audio }) => Uint8Array.from(atob(audio), (c) => c.charCodeAt(0)).buffer);
    job.catch(() => clips.delete(say));
    clips.set(say, job);
    if (clips.size > MAX_CLIPS) clips.delete(clips.keys().next().value);
  }
  return clips.get(say);
}

// Web Audio rather than an <audio> element, so the page's media policy
// doesn't apply. Pausing suspends the whole context.
async function playClip(data, g) {
  if (reading.port) return playInSide(reading.port, data);
  const buffer = await audioCtx.decodeAudioData(data.slice(0));
  if (g !== readGen) return;
  Object.assign(reading.clip, { duration: buffer.duration, started: performance.now() });
  await new Promise((resolve) => {
    const node = audioCtx.createBufferSource();
    node.buffer = buffer;
    node.connect(audioCtx.destination);
    node.onended = () => {
      if (source === node) source = null;
      resolve();
    };
    source = node;
    node.start();
  });
}

// Resolves when the side panel says the clip ended, or reading stops.
function playInSide(port, data) {
  return new Promise((done) => {
    sideClip = { id: (sideClip?.id || 0) + 1, done };
    postSide(port, { type: 'audio', id: sideClip.id, audio: toBase64(data) });
  });
}

function postSide(port, msg) {
  try {
    port.postMessage(msg);
  } catch {}
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

// ---------- cache ----------

function cacheKey(key) {
  // read3: translations that keep a book's names the same.
  return `read3:${key}:${settings.targetLang}:${settings.provider}:${settings.model}`;
}

async function loadCache(key) {
  const k = cacheKey(key);
  return (await chrome.storage.local.get(k))[k] || {};
}

function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveCache, 2000);
}

// Keeps the last CACHE_CHAPTERS chapters.
async function saveCache() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!chapter || !memory.size) return;
  const k = cacheKey(chapter.key);
  const data = Object.fromEntries(memory);
  const { cacheIndex = [] } = await chrome.storage.local.get('cacheIndex');
  const index = [k, ...cacheIndex.filter((x) => x !== k)];
  const drop = index.splice(CACHE_CHAPTERS);
  await chrome.storage.local.set({ [k]: data, cacheIndex: index });
  if (drop.length) await chrome.storage.local.remove(drop);
}

// ---------- settings and messages ----------

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !settings) return;
  const keys = Object.keys(changes).filter((k) => k in DEFAULT_SETTINGS);
  if (!keys.length) return;
  const reset = keys.some((k) => RESET_KEYS.includes(k));
  // Saved under the old language and model before they change.
  if (reset && saveTimer) saveCache();
  for (const k of keys) settings[k] = changes[k].newValue ?? DEFAULT_SETTINGS[k];
  if (keys.some((k) => REVOICE_KEYS.includes(k))) clips.clear();
  if (reset && chapter) {
    const { roots, key } = chapter;
    enterChapter(roots, key);
  }
  if (keys.includes('siteRules')) {
    // Exclusions may change the blocks without changing the sections.
    if (chapter) chapter.size = -1;
    tick();
    queueDraw();
  }
  update();
});

// Answers once settings are loaded: the popup may message a script it has
// only just injected.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!['getState', 'toggleTranslate', 'togglePlay', 'pick'].includes(msg.type)) return;
  ready.then(() => {
    if (msg.type === 'toggleTranslate') setTranslate(!translateOn);
    if (msg.type === 'togglePlay') togglePlay();
    if (msg.type === 'pick') startPicker();
    sendResponse(state());
  });
  return true;
});

function state() {
  const units = chapter?.units || [];
  return {
    found: !!chapter,
    translateOn,
    total: units.length,
    translated: units.filter((u) => memory.has(u.text)).length,
    reading: reading ? { index: reading.i, paused: reading.paused } : null,
    sameLang: chapter?.sameLang ? settings.targetLang : '',
    rule: ruleFor(settings.siteRules, location)?.pattern || '',
    error,
  };
}

async function send(type, payload) {
  const res = await chrome.runtime.sendMessage({ type, ...payload });
  if (!res?.ok) throw new Error(res?.error || 'Extension error');
  return res.result;
}

// ---------- section picker ----------

// Like Stylebot: hover outlines the section under the mouse, Up/Down move to
// the enclosing or inner section, a click adds it to the site rule (or takes
// it out again). Sections in use show green, the automatic one dashed,
// excluded ones red.
let picking = null; // { mode: 'include'|'exclude', scope: 'site'|'page', hover, inner: [] }
let overlay = null;
let drawQueued = false;
const PICK_EVENTS = ['mousemove', 'mousedown', 'mouseup', 'click', 'keydown'];

function startPicker() {
  if (picking) return;
  const rule = ruleFor(settings.siteRules, location);
  picking = { mode: 'include', scope: rule?.pattern && normalizePattern(rule.pattern) === pagePattern(location) ? 'page' : 'site', hover: null, inner: [] };
  overlay = document.createElement('div');
  overlay.className = 'air-overlay';
  overlay.attachShadow({ mode: 'open' });
  document.body.append(overlay);
  for (const type of PICK_EVENTS) document.addEventListener(type, onPickEvent, true);
  addEventListener('scroll', queueDraw, true);
  addEventListener('resize', queueDraw);
  update();
  drawPicker();
}

function stopPicker() {
  if (!picking) return;
  for (const type of PICK_EVENTS) document.removeEventListener(type, onPickEvent, true);
  removeEventListener('scroll', queueDraw, true);
  removeEventListener('resize', queueDraw);
  overlay.remove();
  overlay = picking = null;
  update();
}

// Events on our own bar pass through; everything else on the page is held
// back, so clicking a link picks it instead of following it.
function onPickEvent(event) {
  if (event.composedPath().includes(panel.host)) return;
  if (event.type === 'keydown') return onPickKey(event);
  event.preventDefault();
  event.stopPropagation();
  if (event.type === 'mousemove') {
    const el = event.target.closest?.('.air-tr')?.parentElement || event.target;
    if (el instanceof Element && el !== picking.hover && el !== document.documentElement) {
      picking.hover = el;
      picking.inner = [];
      queueDraw();
    }
  } else if (event.type === 'click' && picking.hover) {
    toggleSection(picking.hover);
  }
}

function onPickKey(event) {
  const hover = picking.hover;
  if (event.key === 'Escape') stopPicker();
  else if (event.key === 'ArrowUp' && hover?.parentElement && hover.parentElement !== document.documentElement) {
    picking.inner.push(hover);
    picking.hover = hover.parentElement;
  } else if (event.key === 'ArrowDown' && picking.inner.length) picking.hover = picking.inner.pop();
  else if (event.key === 'Enter' && hover) toggleSection(hover);
  else return;
  event.preventDefault();
  event.stopPropagation();
  queueDraw();
}

// Edits the rule for this site or page (creating it), then saves; the
// storage listener rescans the page.
async function toggleSection(el) {
  const rules = structuredClone(settings.siteRules || []);
  const pattern = picking.scope === 'page' ? pagePattern(location) : sitePattern(location);
  let rule = rules.find((r) => normalizePattern(r.pattern) === pattern);
  if (!rule) rules.push((rule = { pattern, include: [], exclude: [], keepAuto: false }));
  const list = rule[picking.mode];
  const other = picking.mode === 'include' ? 'exclude' : 'include';
  const existing = list.filter((s) => matches(el, s));
  if (existing.length) rule[picking.mode] = list.filter((s) => !existing.includes(s));
  else list.push(selectorFor(el));
  rule[other] = rule[other].filter((s) => !matches(el, s));
  if (!rule.include.length && !rule.exclude.length && !rule.keepAuto) rules.splice(rules.indexOf(rule), 1);
  await chrome.storage.local.set({ siteRules: rules });
}

async function setKeepAuto(on) {
  const rules = structuredClone(settings.siteRules || []);
  const pattern = picking.scope === 'page' ? pagePattern(location) : sitePattern(location);
  let rule = rules.find((r) => normalizePattern(r.pattern) === pattern);
  if (!rule) rules.push((rule = { pattern, include: [], exclude: [], keepAuto: false }));
  rule.keepAuto = on;
  await chrome.storage.local.set({ siteRules: rules });
}

// A short selector that finds just this element: its id, or tag and stable
// class names, then with its position among same-tag siblings, then the
// same with parents added, until it is unique on the page.
function selectorFor(el) {
  const part = (node) => {
    if (node.id && /^[A-Za-z][\w-]*$/.test(node.id) && !/\d{4,}/.test(node.id)) return `#${node.id}`;
    const classes = [...node.classList].filter((c) => /^[A-Za-z_-][\w-]*$/.test(c) && !/\d{4,}/.test(c) && !c.startsWith('air-')).slice(0, 2);
    return node.tagName.toLowerCase() + classes.map((c) => `.${c}`).join('');
  };
  const nth = (node) => {
    const same = [...(node.parentElement?.children || [node])].filter((c) => c.tagName === node.tagName);
    return same.length > 1 ? `:nth-of-type(${same.indexOf(node) + 1})` : '';
  };
  const unique = (sel) => queryAll(sel).length === 1;
  let plain = part(el);
  let numbered = plain.startsWith('#') ? plain : plain + nth(el);
  for (let node = el.parentElement; ; node = node.parentElement) {
    if (unique(plain)) return plain;
    if (unique(numbered)) return numbered;
    if (!node || node === document.body) return numbered;
    plain = `${part(node)} > ${plain}`;
    numbered = `${part(node)} > ${numbered}`;
  }
}

function queueDraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    drawPicker();
  });
}

function drawPicker() {
  if (!picking) return;
  const rule = ruleFor(settings.siteRules, location);
  const included = new Set((rule?.include || []).flatMap(queryAll));
  const boxes = [];
  for (const root of chapter?.roots || []) boxes.push([root, included.has(root) ? 'in' : 'auto', included.has(root) ? 'included' : 'found automatically']);
  for (const el of (rule?.exclude || []).flatMap(queryAll)) boxes.push([el, 'out', 'excluded']);
  if (picking.hover) boxes.push([picking.hover, 'hover', selectorFor(picking.hover)]);
  const html = boxes
    .map(([el, kind, label]) => {
      const r = el.getBoundingClientRect();
      if (!r.width || r.bottom < 0 || r.top > innerHeight) return '';
      const top = Math.max(r.top, 0);
      const esc = label.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
      return `<div class="box ${kind}" style="left:${r.left}px;top:${top}px;width:${r.width}px;height:${r.bottom - top}px"><span>${esc}</span></div>`;
    })
    .join('');
  overlay.shadowRoot.innerHTML = `
    <style>
      .box { position: fixed; box-sizing: border-box; pointer-events: none; border: 2px solid; border-radius: 3px; }
      .box span { position: absolute; top: 0; left: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        padding: 1px 6px; font: 12px/1.4 system-ui, sans-serif; color: #fff; }
      .in { border-color: #16a34a; background: rgb(22 163 74 / 8%); } .in span { background: #16a34a; }
      .auto { border: 2px dashed #0d9488; } .auto span { background: #0d9488; }
      .out { border-color: #dc2626; background: rgb(220 38 38 / 12%); } .out span { background: #dc2626; }
      .hover { border-color: #2563eb; background: rgb(37 99 235 / 12%); } .hover span { background: #2563eb; top: auto; bottom: 100%; }
    </style>${html}`;
}

// ---------- on-page controls ----------

function createPanel() {
  const host = document.createElement('div');
  host.className = 'air-panel';
  host.setAttribute('translate', 'no');
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      .bar { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-radius: 10px;
        background: #1f2328; color: #fff; font: 13px/1.3 system-ui, sans-serif; box-shadow: 0 4px 16px rgb(0 0 0 / 25%); }
      .bar[hidden] { display: none; }
      .picker { flex-wrap: wrap; max-width: 520px; }
      button, select { border: 0; border-radius: 6px; padding: 5px 10px; background: #3a3f45; color: #fff; font: inherit; cursor: pointer; }
      button:hover, select:hover { background: #4a5058; }
      button.play, button.done { background: #0d9488; min-width: 34px; }
      button.play:hover, button.done:hover { background: #0f766e; }
      button[hidden] { display: none; }
      label { display: flex; align-items: center; gap: 4px; }
      .hint { width: 100%; color: #b8bfc6; font-size: 12px; }
      .status { max-width: 260px; padding: 0 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .status.error { color: #ffb4a8; white-space: normal; }
      .status:empty { display: none; }
      .grip { align-self: stretch; display: flex; align-items: center; margin: -6px 0 -6px -8px; padding: 0 2px 0 6px;
        color: #8b949e; letter-spacing: -3px; cursor: grab; user-select: none; touch-action: none; }
      .grip:hover { color: #fff; }
      .grip.dragging { cursor: grabbing; }
    </style>
    <div class="bar main">
      <span class="grip" title="Drag to move the bar. Double-click to put it back.">⋮⋮</span>
      <button class="tr" type="button"></button>
      <button class="play" type="button" title="Read aloud (Alt+Shift+R)"></button>
      <button class="stop" type="button" title="Stop reading">■</button>
      <button class="pick" type="button" title="Choose which parts of the page to translate">Sections</button>
      <button class="side" type="button" title="Show the text in Chrome's side panel">Side panel</button>
      <span class="status"></span>
    </div>
    <div class="bar picker" hidden>
      <span class="grip" title="Drag to move the bar. Double-click to put it back.">⋮⋮</span>
      <select class="mode"><option value="include">Click to include</option><option value="exclude">Click to exclude</option></select>
      <select class="scope"><option value="site">on this site</option><option value="page">on this page only</option></select>
      <label><input class="keep" type="checkbox" /> Keep automatic article</label>
      <button class="done" type="button">Done</button>
      <span class="hint">Hover a section, click to add or remove it. Up/Down arrow: enclosing or inner section. Esc: done.</span>
    </div>`;
  const $ = (s) => shadow.querySelector(s);
  $('.tr').addEventListener('click', () => setTranslate(!translateOn));
  $('.play').addEventListener('click', () => togglePlay());
  $('.stop').addEventListener('click', stopReading);
  $('.pick').addEventListener('click', startPicker);
  // Opened by the service worker: only extension pages may open it, and only
  // right after a click.
  $('.side').addEventListener('click', () => {
    send('openSidePanel').catch(() => {
      error = 'Open the side panel from the AI Book Reader toolbar button.';
      update();
    });
  });
  $('.done').addEventListener('click', stopPicker);
  $('.mode').addEventListener('change', () => (picking.mode = $('.mode').value));
  $('.scope').addEventListener('change', () => {
    picking.scope = $('.scope').value;
    update();
  });
  $('.keep').addEventListener('change', () => setKeepAuto($('.keep').checked));
  for (const grip of shadow.querySelectorAll('.grip')) dragBar(host, grip);
  return { host, shadow };
}

// ---------- moving the bar ----------
// The bar can be dragged by its grip anywhere in the window. Where it is left
// is kept for the site, held by the window corner nearest to it, so it stays
// put when the window changes size. barPos: { h: 'left' | 'right', x,
// v: 'top' | 'bottom', y }, x and y in pixels from those edges; null for the
// bottom-right corner set in reader.css.

const BAR_POSITIONS = 'barPositions'; // storage: site -> barPos

async function loadBarPos() {
  const { [BAR_POSITIONS]: all = {} } = await chrome.storage.local.get(BAR_POSITIONS);
  barPos = all[location.hostname] || null;
  placeBar();
}

async function saveBarPos() {
  const { [BAR_POSITIONS]: all = {} } = await chrome.storage.local.get(BAR_POSITIONS);
  if (barPos) all[location.hostname] = barPos;
  else delete all[location.hostname];
  await chrome.storage.local.set({ [BAR_POSITIONS]: all });
}

// The window without its scroll bars, which is what a fixed bar sits in.
function viewSize() {
  return { w: document.documentElement.clientWidth || innerWidth, h: document.documentElement.clientHeight || innerHeight };
}

// Puts the bar where barPos says, kept inside the window.
function placeBar() {
  const st = panel.host.style;
  if (!barPos) {
    st.left = st.top = st.right = st.bottom = '';
    return;
  }
  const { w, h } = viewSize();
  const x = Math.max(0, Math.min(barPos.x, w - panel.host.offsetWidth));
  const y = Math.max(0, Math.min(barPos.y, h - panel.host.offsetHeight));
  st.left = barPos.h === 'left' ? `${x}px` : 'auto';
  st.right = barPos.h === 'right' ? `${x}px` : 'auto';
  st.top = barPos.v === 'top' ? `${y}px` : 'auto';
  st.bottom = barPos.v === 'bottom' ? `${y}px` : 'auto';
}

function dragBar(host, grip) {
  let from = null; // { id, dx, dy }: the pointer's offset in the bar
  grip.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const r = host.getBoundingClientRect();
    from = { id: event.pointerId, dx: event.clientX - r.left, dy: event.clientY - r.top };
    grip.setPointerCapture(event.pointerId);
    grip.classList.add('dragging');
  });
  grip.addEventListener('pointermove', (event) => {
    if (event.pointerId !== from?.id) return;
    const { w, h } = viewSize();
    const left = Math.max(0, Math.min(event.clientX - from.dx, w - host.offsetWidth));
    const top = Math.max(0, Math.min(event.clientY - from.dy, h - host.offsetHeight));
    Object.assign(host.style, { left: `${left}px`, top: `${top}px`, right: 'auto', bottom: 'auto' });
  });
  const drop = (event) => {
    if (event.pointerId !== from?.id) return;
    from = null;
    grip.classList.remove('dragging');
    const r = host.getBoundingClientRect();
    const { w, h } = viewSize();
    const right = r.left + r.width / 2 > w / 2;
    const bottom = r.top + r.height / 2 > h / 2;
    barPos = {
      h: right ? 'right' : 'left',
      x: Math.round(right ? w - r.right : r.left),
      v: bottom ? 'bottom' : 'top',
      y: Math.round(bottom ? h - r.bottom : r.top),
    };
    placeBar();
    saveBarPos();
  };
  grip.addEventListener('pointerup', drop);
  grip.addEventListener('pointercancel', drop);
  grip.addEventListener('dblclick', () => {
    barPos = null;
    placeBar();
    saveBarPos();
  });
}

addEventListener('resize', placeBar);
loadBarPos();

function update() {
  if (!panel) return;
  updateSide();
  if (!chapter && !picking) return panel.host.remove();
  const shown = !panel.host.isConnected;
  if (shown) document.body.append(panel.host);
  const $ = (s) => panel.shadow.querySelector(s);
  const switched = $('.main').hidden !== !!picking;
  $('.main').hidden = !!picking;
  $('.picker').hidden = !picking;
  // Kept inside the window: it may have been smaller when last placed, and
  // the picker is bigger than the bar.
  if (shown || switched) placeBar();
  if (picking) {
    $('.mode').value = picking.mode;
    $('.scope').value = picking.scope;
    const pattern = picking.scope === 'page' ? pagePattern(location) : sitePattern(location);
    $('.keep').checked = !!settings.siteRules.find((r) => normalizePattern(r.pattern) === pattern)?.keepAuto;
    return;
  }
  const s = state();
  $('.tr').textContent = translateOn ? 'Hide translation' : 'Translate';
  $('.tr').hidden = !!s.sameLang;
  // WeRead's pages are a canvas: there is nothing on them to pick.
  $('.pick').hidden = weread;
  $('.play').textContent = reading && !reading.paused ? '❚❚' : '▶';
  $('.stop').hidden = !reading;
  $('.status').textContent = statusText(s);
  $('.status').classList.toggle('error', !!error);
}

function statusText(s) {
  if (error) return error;
  if (reading) return `Reading ${reading.i + 1} of ${s.total}${reading.paused ? ' (paused)' : ''}`;
  if (s.sameLang) return `Already in ${s.sameLang}`;
  if (translateOn && s.translated < s.total && held()) return `Translated ${s.translated} of ${s.total} - paused while Summary shows`;
  if (translateOn) return s.translated < s.total ? `Translated ${s.translated} of ${s.total}` : 'All translated';
  return '';
}

// Every open side panel shows the Summary tab: no new translations start, so
// the summary is the only AI request. Reading aloud still gets its own.
function held() {
  return sideTabs.size > 0 && [...sideTabs.values()].every((t) => t === 'guide');
}

// ---------- side panel ----------

// sidepanel.js connects to the active tab's page script and shows the
// chapter there: each block's text and translation, the block being read,
// and the controls. Reading itself stays here.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'side') return;
  sidePorts.add(port);
  port.onDisconnect.addListener(() => {
    sidePorts.delete(port);
    sideTabs.delete(port);
    if (reading?.port === port) stopReading();
    ready.then(() => {
      pump(); // a panel on the Summary tab closed: translation goes on
      update();
    });
  });
  port.onMessage.addListener((msg) =>
    ready.then(() => {
      if (msg.type === 'ended' && sideClip?.id === msg.id) {
        sideClip.done();
        sideClip = null;
      }
      if (msg.type === 'play' && chapter) play(msg.index, port);
      if (msg.type === 'togglePlay') togglePlay(port);
      if (msg.type === 'stop') stopReading();
      if (msg.type === 'toggleTranslate') setTranslate(!translateOn);
      if (msg.type === 'tab') {
        sideTabs.set(port, msg.tab);
        pump();
        update();
      }
    }),
  );
  ready.then(() => {
    sideSent = '';
    update();
  });
});

// The blocks go only when they change; the state, every time.
function updateSide() {
  if (!sidePorts.size || !settings) return;
  const blocks = (chapter?.units || []).map((u) => ({
    text: u.text,
    tr: translateOn && !chapter.sameLang && !isCodeOnly(u.text) ? memory.get(u.text) || '' : '',
    heading: /^H\d$/.test(u.el.tagName),
  }));
  const content = JSON.stringify({ key: chapter?.key, blocks });
  const s = state();
  const msg = { type: 'state', state: { ...s, status: statusText(s), title: bookTitle(), book: bookKey() } };
  if (content !== sideSent) msg.blocks = blocks;
  sideSent = content;
  for (const port of sidePorts) port.postMessage(msg);
}

// ---------- WeRead ----------

// WeRead draws book pages on a canvas, so the page has no text to translate.
// weread-capture.js keeps the chapter HTML WeRead decrypts; it is laid out
// off screen and used as the article, and shows in the side panel.
function showChapterText(html) {
  if (html === (pane?.html ?? '')) return;
  pane?.host.remove();
  pane = /\S/.test(html) ? buildPane(html, hashText(html), wereadTitles().book) : null;
  if (pane) pane.html = html;
}

// Only the text and its structure are kept: no styles, images or attributes.
function buildPane(html, hash, title) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.body.querySelectorAll('script,style,link,meta,iframe,object,embed,img,svg,video,audio,canvas').forEach((n) => n.remove());
  for (const el of doc.body.querySelectorAll('*')) for (const { name } of [...el.attributes]) el.removeAttribute(name);
  // Paragraphs written as plain divs become <p>, so they count as blocks.
  for (const div of [...doc.body.querySelectorAll('div')].reverse()) {
    if (div.querySelector(NESTED) || !/\S/.test(div.textContent)) continue;
    const p = doc.createElement('p');
    p.append(...div.childNodes);
    div.replaceWith(p);
  }
  const host = document.createElement('div');
  host.className = 'air-source';
  host.setAttribute('aria-hidden', 'true');
  host.append(...doc.body.childNodes);
  document.body.append(host);
  return { hash, title, host, root: host };
}

// ---------- WeRead: marking the page ----------

// The block being read is found among the characters WeRead drew on the two
// page canvases (weread-capture.js has them) and marked with boxes, one per
// line. When it is on neither page, the book is turned towards it with
// WeRead's own page buttons.
let pageMarks = null;
let turnedAt = 0;
let turnedPages = null;
let pageEnd = null; // { i, at }: block i leaves the page at this share of its audio
let carryOn = null; // { port, until }: reading goes on in the next chapter once it opens
let ourTurnUntil = 0; // the next page drawn before this is the turn we made
let drawnText = ''; // the characters on the pages last drawn
// { i, pages }: the reader turned the pages away from the voice while it read
// block i, to pages with these characters.
let followHeld = null;
const MATCH_CHARS = 10;

let overlayFrame = 0;

// Called by weread-capture.js when WeRead has drawn the pages. A turn we did
// not make is the reader's: the voice stops pulling the book along (so they
// can page back, even into the chapter before) until they turn to where it
// is reading, it reads on into the pages they are on, or reading starts
// somewhere else. See markOnPage.
function pagesDrawn() {
  const text = pageChars().map((c) => c.ch).join('');
  if (text !== drawnText) {
    if (Date.now() < ourTurnUntil) ourTurnUntil = 0; // the one turn we made
    else if (reading && !followHeld) followHeld = { i: reading.i, pages: text };
  }
  drawnText = text;
  placePageOverlays();
}

// The marks and play buttons are fixed boxes over the canvas, so they move
// with it.
function placePageOverlays() {
  cancelAnimationFrame(overlayFrame);
  overlayFrame = requestAnimationFrame(() => {
    markOnPage();
    drawPagePlays(true);
  });
}

if (weread) {
  addEventListener('resize', placePageOverlays);
  addEventListener('scroll', placePageOverlays, { capture: true, passive: true });
  // WeRead acts on presses on the page (selecting text, the toolbar); a
  // press on our buttons is ours alone.
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
    document.addEventListener(type, (event) => event.target.closest?.('.air-page-play') && event.stopPropagation(), true);
  }
}

function markOnPage() {
  pageMarks?.remove();
  pageMarks = null;
  const u = reading && chapter?.units[reading.i];
  if (!u) return;
  const chars = pageChars();
  const onPage = chars.map((c) => c.ch).join('');
  const found = locate(onPage, u.text);
  if (!found) return turnTowards(onPage);
  // Still the pages turned to, with the block that was being read: the part
  // the voice has got to may be further on, so the hold stays.
  if (followHeld && (followHeld.i !== reading.i || followHeld.pages !== drawnText)) followHeld = null;
  // The block goes on over the page: turn when the voice gets that far.
  pageEnd = found.rest > 0 ? { i: reading.i, at: (found.from + found.end - found.start) / found.length } : null;
  const canvases = document.querySelectorAll('.wr_canvasContainer canvas');
  const lines = new Map();
  for (const { page, g } of chars.slice(found.start, found.end)) {
    const key = `${page}:${Math.round(g[2])}`;
    const line = lines.get(key) || { page, left: g[1], top: g[2], right: g[1] + g[3], bottom: g[2] + g[4] };
    line.left = Math.min(line.left, g[1]);
    line.right = Math.max(line.right, g[1] + g[3]);
    line.bottom = Math.max(line.bottom, g[2] + g[4]);
    lines.set(key, line);
  }
  pageMarks = document.createElement('div');
  pageMarks.className = 'air-page-marks';
  for (const line of lines.values()) {
    const r = canvases[line.page]?.getBoundingClientRect();
    if (!r) continue;
    const box = pageMarks.appendChild(document.createElement('div'));
    box.style.cssText = `left:${r.left + line.left - 3}px;top:${r.top + line.top - 3}px;width:${line.right - line.left + 6}px;height:${line.bottom - line.top + 6}px`;
  }
  document.body.append(pageMarks);
}

// A ▶ beside the first line of each paragraph that starts on the pages, to
// read aloud from there.
let pagePlays = null;
let playsDrawn = null; // [pages, units] the buttons were placed for

function drawPagePlays(force = false) {
  const pages = wereadPageGlyphs();
  if (!force && playsDrawn?.[0] === pages && playsDrawn[1] === chapter?.units) return;
  playsDrawn = [pages, chapter?.units];
  pagePlays?.remove();
  pagePlays = null;
  if (!chapter) return;
  const chars = pageChars();
  const onPage = chars.map((c) => c.ch).join('');
  const shown = shownRange(onPage);
  if (!shown) return;
  const canvases = document.querySelectorAll('.wr_canvasContainer canvas');
  pagePlays = document.createElement('div');
  pagePlays.className = 'air-page-plays';
  for (let i = shown.first; i <= shown.last; i++) {
    const found = locate(onPage, chapter.units[i].text);
    if (!found || found.from > 0) continue; // begun on the page before
    const { page, g } = chars[found.start];
    const r = canvases[page]?.getBoundingClientRect();
    if (!r) continue;
    const button = pagePlays.appendChild(document.createElement('button'));
    button.type = 'button';
    button.className = 'air-page-play';
    button.title = 'Read aloud from here';
    button.textContent = '▶';
    button.dataset.i = i;
    button.style.cssText = `left:${r.left + g[1] - 22}px;top:${r.top + g[2] + g[4] / 2 - 8}px`;
  }
  document.body.append(pagePlays);
}

function pageChars() {
  const chars = [];
  for (const page of wereadPageGlyphs()) {
    for (const g of page.glyphs) for (const ch of g[0]) if (/\S/.test(ch)) chars.push({ ch, page: page.index, g });
  }
  return chars;
}

// Where the block's text is among the characters on the pages: all of it, or
// the part on these pages when it starts or ends on another one.
function locate(onPage, text) {
  const want = squash(text.replace(/`/g, ''));
  if (!want || !onPage) return null;
  const head = want.slice(0, MATCH_CHARS);
  let start = onPage.indexOf(head);
  let from = 0;
  if (start < 0) {
    // Begun on the page before: the pages start partway into the block.
    from = want.indexOf(onPage.slice(0, Math.min(MATCH_CHARS, onPage.length)));
    if (from <= 0) return null;
    start = 0;
  }
  const end = start + Math.min(want.length - from, onPage.length - start);
  return { start, end, from, length: want.length, rest: want.length - from - (end - start) };
}

// One click per page drawn, so a turn finishes before the next.
function turnTowards(onPage) {
  if (!settings.followVoice || followHeld || !onPage) return;
  if (turnedPages === wereadPageGlyphs() && Date.now() - turnedAt < 3000) return;
  const shown = shownRange(onPage);
  // A chapter reading went on into is ahead of the pages.
  if (!shown) return chapter.carried && turnPage(true);
  const forward = reading.i > shown.last;
  if (!forward && reading.i > shown.first) return;
  turnPage(forward);
}

function turnPage(forward) {
  const button = document.querySelector(forward ? '.renderTarget_pager_button_right' : '.renderTarget_pager_button:not(.renderTarget_pager_button_right)');
  if (!button) return;
  turnedAt = Date.now();
  ourTurnUntil = turnedAt + 2000;
  turnedPages = wereadPageGlyphs();
  button.click();
}

// How far through its audio the block being read is, 0..1. The characters
// are taken to be read at an even pace.
function clipProgress() {
  const clip = reading?.clip;
  if (!clip?.duration) return 0;
  const now = performance.now();
  const paused = clip.pausedFor + (clip.pausedAt ? now - clip.pausedAt : 0);
  return (now - clip.started - paused) / 1000 / clip.duration;
}

if (weread) {
  setInterval(() => {
    if (!pageEnd || !reading || reading.paused || pageEnd.i !== reading.i || !settings.followVoice || followHeld) return;
    if (clipProgress() < pageEnd.at) return;
    pageEnd = null;
    turnPage(true);
  }, 250);
}

// The pages show one run of blocks; the longest run found, since a short
// block (a date, say) can also turn up inside another one.
function shownRange(onPage) {
  let best = null;
  let first = -1;
  chapter.units.forEach((u, i) => {
    if (!locate(onPage, u.text)) return (first = -1);
    if (first < 0) first = i;
    if (!best || i - first > best.last - best.first) best = { first, last: i };
  });
  return best;
}

// At the end of a WeRead chapter, reading goes on into the next one. Its text
// is ready if WeRead has laid it out (it does so ahead of time); if not,
// turning the page makes it. tick then switches to it, and enterChapter
// starts reading it.
function nextChapter() {
  const port = reading.port;
  stopReading();
  if (!wereadGoNext()) return;
  carryOn = { port, until: Date.now() + 15000 };
  if (!wereadHasChapter(wereadAhead.title)) turnPage(true);
  tick();
}

function hashText(text) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
