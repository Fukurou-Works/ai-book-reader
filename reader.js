// Translates the main article of a page (or an O'Reilly book chapter) block
// by block, shows each translation under its original, and reads the
// translations aloud with Azure Speech. Runs on learning.oreilly.com always,
// and on other sites when started from the popup or turned on for the site.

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
let chapter = null; // { key, roots, size, ready, units: [{ el, text, node }] }
let gen = 0; // bumped per chapter, so late replies for an old one are dropped
let memory = new Map(); // original text -> translation, this chapter
let pending = new Map(); // original text -> batch promise
let active = 0;
let error = '';
let saveTimer = null;

let reading = null; // { i, paused }
let readGen = 0;
let audioCtx = null;
let source = null;
let highlighted = null;
const clips = new Map(); // translation -> Promise<ArrayBuffer> (MP3)

const panel = createPanel();
const siteRoot = () => SITE_ROOTS.map((s) => document.querySelector(s)).find(Boolean);
const generic = !siteRoot() && location.hostname !== 'learning.oreilly.com';
let article = null; // found on this URL: { key, root }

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
  const key = location.href.replace(/#.*/, '');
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
  chapter = { key, roots, size: 0, ready: false, units: [] };
  rescan(roots);
  update();
  const saved = await loadCache(key);
  if (g !== gen) return;
  for (const [text, tr] of Object.entries(saved)) if (!memory.has(text)) memory.set(text, tr);
  chapter.ready = true;
  renderAll();
  pump();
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
  for (const u of chapter.units) if (isCodeOnly(u.text) && !memory.has(u.text)) memory.set(u.text, u.text);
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
  if (on && !settings.apiKey) error = 'Add your AI key in the extension settings first.';
  if (!on) stopReading();
  renderAll();
  pump();
  update();
}

// Starts batches, nearest to where the reader is first.
function pump() {
  if (!chapter?.ready || !translateOn || error) return;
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
    title: bookTitle(),
    chapter: units.find((u) => /^H\d$/.test(u.el.tagName))?.text || '',
    before: units.slice(Math.max(0, from - 3), from).map((u) => u.text),
    after: units.slice(last + 1, last + 3).map((u) => u.text),
  })
    .then((out) => {
      if (g !== gen) return;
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
  return document.querySelector('meta[property="og:book:title"], meta[property="og:title"]')?.content || document.title;
}

function firstVisible() {
  const units = chapter?.units || [];
  const i = units.findIndex((u) => u.el.getBoundingClientRect().bottom > 100);
  return Math.max(0, i);
}

// ---------- display ----------

function renderAll() {
  chapter?.units.forEach(renderUnit);
}

// The translation goes inside the block, before any nested list or table.
function renderUnit(u) {
  const tr = translateOn && !isCodeOnly(u.text) ? memory.get(u.text) : '';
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
    const button = event.target.closest?.('.air-play');
    if (!button || !chapter) return;
    event.preventDefault();
    event.stopPropagation();
    const i = chapter.units.findIndex((u) => u.node?.contains(button));
    if (i >= 0) play(i);
  },
  true,
);

function highlight(u) {
  if (highlighted !== u?.el) highlighted?.classList.remove('air-reading');
  highlighted = u?.el || null;
  if (!highlighted) return;
  highlighted.classList.add('air-reading');
  follow(highlighted);
}

// Scrolls so the whole block, translation included, shows between the
// page's fixed header and footer bars.
function follow(el) {
  if (!settings.followVoice || !el.isConnected) return;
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

function togglePlay() {
  if (!chapter) return;
  if (!reading) return play(firstVisible());
  if (reading.paused) {
    reading.paused = false;
    audioCtx?.resume();
  } else {
    reading.paused = true;
    audioCtx?.suspend();
  }
  update();
}

async function play(from) {
  stopReading();
  // Created and resumed before any await, while the click still counts.
  audioCtx ||= new AudioContext();
  audioCtx.resume();
  if (!translateOn) setTranslate(true);
  error = '';
  if (!settings.apiKey || !settings.azureKey) {
    error = 'Add your AI key and Azure Speech key in the extension settings first.';
    return update();
  }
  pump();
  const g = ++readGen;
  reading = { i: from, paused: false };
  update();
  try {
    while (g === readGen && reading.i < chapter.units.length) {
      highlight(chapter.units[reading.i]);
      update();
      for (let k = 1; k <= AHEAD; k++) prepare(reading.i + k).catch(() => {});
      const data = await prepare(reading.i);
      if (g !== readGen) return;
      // Again now that the translation is in and the block is taller.
      follow(chapter.units[reading.i].el);
      if (data) await playClip(data, g);
      if (g !== readGen) return;
      reading.i++;
    }
    if (g === readGen) stopReading();
  } catch (err) {
    if (g !== readGen) return;
    stopReading();
    error = err.message;
    update();
  }
}

function stopReading() {
  readGen++;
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
  const buffer = await audioCtx.decodeAudioData(data.slice(0));
  if (g !== readGen) return;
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

// ---------- cache ----------

function cacheKey(key) {
  return `read2:${key}:${settings.targetLang}:${settings.provider}:${settings.model}`;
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
    </style>
    <div class="bar main">
      <button class="tr" type="button"></button>
      <button class="play" type="button" title="Read aloud (Alt+Shift+R)"></button>
      <button class="stop" type="button" title="Stop reading">■</button>
      <button class="pick" type="button" title="Choose which parts of the page to translate">Sections</button>
      <span class="status"></span>
    </div>
    <div class="bar picker" hidden>
      <select class="mode"><option value="include">Click to include</option><option value="exclude">Click to exclude</option></select>
      <select class="scope"><option value="site">on this site</option><option value="page">on this page only</option></select>
      <label><input class="keep" type="checkbox" /> Keep automatic article</label>
      <button class="done" type="button">Done</button>
      <span class="hint">Hover a section, click to add or remove it. Up/Down arrow: enclosing or inner section. Esc: done.</span>
    </div>`;
  const $ = (s) => shadow.querySelector(s);
  $('.tr').addEventListener('click', () => setTranslate(!translateOn));
  $('.play').addEventListener('click', togglePlay);
  $('.stop').addEventListener('click', stopReading);
  $('.pick').addEventListener('click', startPicker);
  $('.done').addEventListener('click', stopPicker);
  $('.mode').addEventListener('change', () => (picking.mode = $('.mode').value));
  $('.scope').addEventListener('change', () => {
    picking.scope = $('.scope').value;
    update();
  });
  $('.keep').addEventListener('change', () => setKeepAuto($('.keep').checked));
  return { host, shadow };
}

function update() {
  if (!panel) return;
  if (!chapter && !picking) return panel.host.remove();
  if (!panel.host.isConnected) document.body.append(panel.host);
  const $ = (s) => panel.shadow.querySelector(s);
  $('.main').hidden = !!picking;
  $('.picker').hidden = !picking;
  if (picking) {
    $('.mode').value = picking.mode;
    $('.scope').value = picking.scope;
    const pattern = picking.scope === 'page' ? pagePattern(location) : sitePattern(location);
    $('.keep').checked = !!settings.siteRules.find((r) => normalizePattern(r.pattern) === pattern)?.keepAuto;
    return;
  }
  const s = state();
  $('.tr').textContent = translateOn ? 'Hide translation' : 'Translate';
  $('.play').textContent = reading && !reading.paused ? '❚❚' : '▶';
  $('.stop').hidden = !reading;
  let text = '';
  if (error) text = error;
  else if (reading) text = `Reading ${reading.i + 1} of ${s.total}${reading.paused ? ' (paused)' : ''}`;
  else if (translateOn) text = s.translated < s.total ? `Translated ${s.translated} of ${s.total}` : 'All translated';
  $('.status').textContent = text;
  $('.status').classList.toggle('error', !!error);
}
