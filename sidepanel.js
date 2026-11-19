// Shows the active tab's article, as the page script found it: each block's
// text and translation, the block being read, and the reading controls. The
// page script does the work; this connects to it and follows the tab. A PDF
// or EPUB has no page script: sidepanel-book.js reads it here, behind the
// same kind of connection. The Summary tab has a summary of the article (from
// the AI model, through background.js). From the Text tab, the text can go to
// a book in Fukurou Library as a new chapter (library.js), and an O'Reilly
// book can go there whole, as a new book (oreilly-import.js).
const $ = (id) => document.getElementById(id);

let port = null;
let tabId = null;
let reading = -1;
// Reading started here plays here: Chrome lets a page play sound only after a
// click in it, and a click in the side panel doesn't count for the tab.
let audioCtx = null;
let source = null;

let blocks = []; // the article's blocks, as last sent
let articleKey = ''; // the article's text, hashed; '' when there is none
let articleTitle = '';
let articleBook = ''; // the book (or page) whose names the translation keeps the same
const guides = new Map(); // articleKey -> { status: 'loading' | 'done' | 'error', guide, error }
let guideTimer = 0;
let tab = 'text';
let found = false; // the page has an article
try {
  tab = localStorage.getItem('tab') === 'guide' ? 'guide' : 'text';
} catch {}

// The text as a new chapter of a book in Fukurou Library: the original, or
// the translation where there is one.
let bookSectionTitle = ''; // the PDF or EPUB section showing
const library = FukurouLibrary.panel($('library'), {
  title: () => bookSectionTitle || articleTitle,
  choices: () =>
    blocks.some((b) => b.tr)
      ? [
          { value: 'original', label: 'Original' },
          { value: 'translation', label: 'Translation' },
        ]
      : [],
  paragraphs: (choice) => blocks.map((b) => ({ text: choice === 'translation' && b.tr ? b.tr : b.text, heading: !!b.heading })),
});
$('toLibrary').addEventListener('click', () => {
  importer.close();
  library.toggle();
});

// The whole O'Reilly book in the tab, to Fukurou Library as a new book.
let oreillyBook = ''; // the book's id when the tab shows an O'Reilly book
const importer = OreillyImport.panel($('import'), { tabId: () => tabId });
$('toImport').addEventListener('click', () => {
  library.close();
  importer.toggle();
});

async function checkOreilly(id) {
  const book = await OreillyImport.bookOf(id);
  if (id !== tabId) return;
  oreillyBook = book?.id || '';
  showLibraryButton();
}

showTab(tab);

let attachSeq = 0; // see attach
attach();
chrome.tabs.onActivated.addListener(attach);
// The page script may not be there yet (a page still loading, or another
// site before the popup starts it), and goes away when the page reloads.
setInterval(() => port || attach(), 2000);
// A tab going to another page (to or from a PDF, say).
chrome.tabs.onUpdated.addListener((id, info) => {
  if (id === tabId && (info.url || info.status === 'loading')) attach();
});

async function attach() {
  const seq = ++attachSeq;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const bookUrl = tab?.id ? await BookReader.urlOf(tab) : '';
  // Only the latest call goes on: they can overlap.
  if (seq !== attachSeq || !tab?.id) return;
  if (tab.id === tabId && port && (port.url || '') === bookUrl) return checkOreilly(tab.id);
  connect(tab.id, bookUrl);
  checkOreilly(tab.id);
}

function connect(id, bookUrl) {
  port?.disconnect();
  tabId = id;
  const p = bookUrl ? BookReader.open(bookUrl, id) : chrome.tabs.connect(id, { name: 'side', frameId: 0 });
  port = p;
  bookList = '';
  renderBook(null);
  p.onMessage.addListener(onMessage);
  // The Summary tab holds translation; see showTab.
  p.postMessage({ type: 'tab', tab });
  p.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port !== p) return;
    port = null;
    found = false;
    showLibraryButton();
    showEmpty('No article on this page. On sites other than O\'Reilly and WeRead, and for PDFs and EPUBs, start AI Book Reader from its toolbar button first.');
  });
}

function onMessage(msg) {
  if (msg.type === 'audio') return playClip(msg);
  if (msg.type === 'audioPause') return audioCtx?.suspend();
  if (msg.type === 'audioResume') return audioCtx?.resume();
  if (msg.type === 'audioStop') return stopClip();
  const { state } = msg;
  articleTitle = state.title || '';
  articleBook = state.book || '';
  renderBook(msg.doc);
  if (msg.blocks) renderBlocks(msg.blocks);
  if (msg.scrollTo >= 0) showBlock(msg.scrollTo);
  $('title').textContent = state.title || 'AI Book Reader';
  $('play').textContent = state.reading && !state.reading.paused ? '❚❚' : '▶';
  $('stop').hidden = !state.reading;
  $('translate').textContent = state.translateOn ? 'Hide translation' : 'Translate';
  $('translate').hidden = !!state.sameLang || !state.found;
  $('play').disabled = !state.found;
  found = !!state.found;
  showLibraryButton();
  $('status').textContent = state.status;
  $('status').classList.toggle('error', !!state.error);
  if (!state.found) showEmpty(msg.doc ? msg.doc.message : 'Waiting for the article on this page...');
  markReading(state.reading ? state.reading.index : -1);
}

function renderBlocks(list) {
  setArticle(list);
  library.updateChoices();
  const main = $('blocks');
  main.replaceChildren();
  blocks.forEach((b, i) => {
    const el = document.createElement('div');
    el.className = `block${b.heading ? ' heading' : ''}`;
    el.dataset.i = i;
    const from = document.createElement('button');
    from.className = 'from';
    from.type = 'button';
    from.title = 'Read aloud from here';
    from.textContent = '▶';
    el.append(from, inline(b.text));
    if (b.tr) {
      const tr = document.createElement('div');
      tr.className = 'tr';
      tr.append(inline(b.tr));
      el.append(tr);
    }
    main.append(el);
  });
  $('empty').textContent = '';
  const was = reading;
  reading = -1;
  markReading(was, false);
}

// Inline code comes in backticks.
function inline(text) {
  const span = document.createElement('span');
  for (const part of text.split(/(`[^`]+`)/)) {
    if (/^`[^`]+`$/.test(part)) span.appendChild(document.createElement('code')).textContent = part.slice(1, -1);
    else span.append(part);
  }
  return span;
}

function markReading(i, scroll = true) {
  if (i === reading) return;
  document.querySelector('.block.reading')?.classList.remove('reading');
  reading = i;
  const el = document.querySelector(`.block[data-i="${i}"]`);
  if (!el) return;
  el.classList.add('reading');
  if (scroll) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function showEmpty(text) {
  setArticle([]);
  $('blocks').replaceChildren();
  $('empty').textContent = text;
  reading = -1;
}

async function playClip({ id, audio }) {
  stopClip();
  audioCtx ||= new AudioContext();
  const data = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0)).buffer;
  const buffer = await audioCtx.decodeAudioData(data);
  const node = audioCtx.createBufferSource();
  node.buffer = buffer;
  node.connect(audioCtx.destination);
  node.onended = () => {
    if (source !== node) return;
    source = null;
    port?.postMessage({ type: 'ended', id });
  };
  source = node;
  node.start();
}

function stopClip() {
  const node = source;
  source = null;
  try {
    node?.stop();
  } catch {}
  audioCtx?.resume();
}

function send(type, extra = {}) {
  port?.postMessage({ type, ...extra });
}

// Starting to read: the click lets this page play sound.
function startAudio() {
  audioCtx ||= new AudioContext();
  audioCtx.resume();
}

$('play').addEventListener('click', () => {
  startAudio();
  // Where to start, for a PDF or EPUB: the page script finds that itself.
  send('togglePlay', { from: firstShown() });
});
$('stop').addEventListener('click', () => send('stop'));
$('translate').addEventListener('click', () => send('toggleTranslate'));
$('blocks').addEventListener('click', (event) => {
  const button = event.target.closest('.from');
  if (!button) return;
  startAudio();
  send('play', { index: Number(button.parentElement.dataset.i) });
});

// The first block showing in the Text tab (or last showing, while the Summary
// tab is open).
let lastShown = 0;
function firstShown() {
  if ($('text').hidden) return lastShown;
  const main = $('blocks');
  const edge = main.getBoundingClientRect().top + 4;
  const el = [...main.children].find((b) => b.getBoundingClientRect().bottom > edge);
  lastShown = el ? Number(el.dataset.i) : 0;
  return lastShown;
}

function showBlock(i) {
  if (i === 0) $('blocks').scrollTop = 0;
  else document.querySelector(`.block[data-i="${i}"]`)?.scrollIntoView({ block: 'start' });
}

// ---------- PDF and EPUB sections and access ----------

let bookList = ''; // the sections in the list, as JSON
let bookSection = -1;
let viewTimer = 0;

// doc: from sidepanel-book.js, or null for a web page.
function renderBook(doc) {
  $('bookbar').hidden = !doc?.sections.length;
  $('book-access').hidden = !doc?.access;
  bookSection = doc ? doc.section : -1;
  bookSectionTitle = doc?.sections[doc.section]?.title || '';
  renderExport(doc?.sections.length ? doc.export : null);
  if (!doc) return;
  const list = JSON.stringify(doc.sections);
  if (list !== bookList) {
    bookList = list;
    const indent = String.fromCharCode(160).repeat(3);
    $('chapter').replaceChildren(...doc.sections.map((s, i) => new Option(indent.repeat(s.level) + s.title, String(i))));
  }
  if (doc.section >= 0) $('chapter').value = String(doc.section);
  $('prevChapter').disabled = doc.section <= 0;
  $('nextChapter').disabled = doc.section < 0 || doc.section >= doc.sections.length - 1;
  $('allow').hidden = doc.access !== 'permission';
  $('allow').textContent = `Allow access to ${doc.host}`;
  $('pick-file').hidden = doc.access !== 'file';
  $('pick-file-text').textContent = `Choose the ${doc.kind === 'epub' ? 'EPUB' : 'PDF'} file`;
}

$('chapter').addEventListener('change', () => send('section', { index: Number($('chapter').value) }));
$('prevChapter').addEventListener('click', () => send('section', { index: bookSection - 1 }));
$('nextChapter').addEventListener('click', () => send('section', { index: bookSection + 1 }));
$('allow').addEventListener('click', () => send('allow'));
$('book-file').addEventListener('change', async () => {
  const file = $('book-file').files[0];
  $('book-file').value = '';
  if (file) send('file', { data: await file.arrayBuffer() });
});

// The whole book's translation as a text or Markdown file: sidepanel-book.js
// does it and says which buttons to show.
const EXPORT_BUTTONS = ['go', 'resume', 'stop', 'partial', 'cancel', 'close'];

function renderExport(job) {
  $('export').hidden = !job;
  $('exportTxt').disabled = $('exportMd').disabled = !!job && job.phase !== 'done';
  if (!job) return;
  $('export-text').textContent = job.text;
  $('export-text').classList.toggle('error', job.phase === 'error');
  $('export-progress').hidden = job.progress < 0;
  if (job.progress >= 0) $('export-progress').value = job.progress;
  for (const name of EXPORT_BUTTONS) $(`export-${name}`).hidden = !job.buttons.includes(name);
}

$('exportTxt').addEventListener('click', () => send('export', { action: 'start', format: 'txt' }));
$('exportMd').addEventListener('click', () => send('export', { action: 'start', format: 'md' }));
for (const name of EXPORT_BUTTONS) $(`export-${name}`).addEventListener('click', () => send('export', { action: name }));

// A PDF or EPUB keeps its place: where the reader has scrolled to.
$('blocks').addEventListener(
  'scroll',
  () => {
    clearTimeout(viewTimer);
    viewTimer = setTimeout(() => port?.name === 'book' && send('view', { index: firstShown(), section: bookSection }), 300);
  },
  { passive: true },
);

// Alt+Shift+R on a PDF or EPUB tab: background.js asks here first.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type !== 'bookCommand' || port?.name !== 'book' || msg.tabId !== tabId) return;
  send('togglePlay', { from: firstShown() });
  sendResponse({ handled: true });
});

// ---------- text size ----------

const TEXT_SIZES = { min: 12, max: 28, default: 15 };
let textSize = TEXT_SIZES.default;
try {
  textSize = Number(localStorage.getItem('textSize')) || TEXT_SIZES.default;
} catch {}
setTextSize(textSize);

function setTextSize(px) {
  textSize = Math.min(TEXT_SIZES.max, Math.max(TEXT_SIZES.min, px));
  document.body.style.setProperty('--text-size', `${textSize}px`);
  $('smaller').disabled = textSize <= TEXT_SIZES.min;
  $('larger').disabled = textSize >= TEXT_SIZES.max;
  try {
    localStorage.setItem('textSize', String(textSize));
  } catch {}
}

$('smaller').addEventListener('click', () => setTextSize(textSize - 1));
$('larger').addEventListener('click', () => setTextSize(textSize + 1));

// ---------- font ----------

// Chosen here from the fonts installed on the computer, or by name in the
// settings ("Other font...").
let font = { panelFont: 'default', panelFontName: '' };
let fontSeq = 0;

async function loadFont() {
  const { panelFont, panelFontName } = await getSettings();
  font = { panelFont, panelFontName };
  const seq = ++fontSeq;
  const { stack } = await panelFontInfo(font);
  if (seq !== fontSeq) return;
  document.body.style.setProperty('--text-font', stack ? `${stack}, system-ui, sans-serif` : 'inherit');
  renderFonts(seq);
}

// Fonts that aren't installed are listed (so they can be installed) but
// can't be chosen. A font that comes in weights lists the installed ones, or
// its name once if none is.
async function renderFonts(seq = fontSeq) {
  const checked = await Promise.all(
    PANEL_FONTS.map(async (f) => ({ f, ok: (await panelFontInfo({ panelFont: f.id })).installed })),
  );
  const custom = font.panelFontName.trim();
  const customOk = custom && (await panelFontInfo({ panelFont: 'other', panelFontName: custom })).installed;
  if (seq !== fontSeq) return;
  const option = (label, value, ok) => {
    const o = new Option(ok ? label : `${label} (not installed)`, value);
    o.disabled = !ok && value !== font.panelFont;
    return o;
  };
  const list = [];
  const families = new Set();
  for (const { f, ok } of checked) {
    if (!f.family) {
      list.push(option(f.name, f.id, ok));
      continue;
    }
    if (families.has(f.family)) continue;
    families.add(f.family);
    const shown = checked.filter((c) => c.f.family === f.family && (c.ok || c.f.id === font.panelFont));
    if (shown.length) list.push(...shown.map((c) => option(c.f.name, c.f.id, c.ok)));
    else list.push(option(f.family, f.id, false));
  }
  if (custom) list.push(option(custom, 'other', customOk));
  list.push(new Option('Other font...', 'more'));
  $('font').replaceChildren(...list);
  $('font').value = font.panelFont === 'other' && !custom ? 'default' : font.panelFont;
  // A font no longer in the list.
  if ($('font').selectedIndex < 0) $('font').value = 'default';
}

$('font').addEventListener('change', () => {
  const value = $('font').value;
  if (value !== 'more') return chrome.storage.local.set({ panelFont: value });
  renderFonts();
  chrome.tabs.create({ url: chrome.runtime.getURL('options.html#font') });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && ('panelFont' in changes || 'panelFontName' in changes)) loadFont();
});
loadFont();

// ---------- tabs ----------

function showTab(name) {
  tab = name;
  try {
    localStorage.setItem('tab', name);
  } catch {}
  for (const button of document.querySelectorAll('.tabs button')) {
    button.setAttribute('aria-selected', String(button.dataset.tab === name));
  }
  $('guide').hidden = name !== 'guide';
  $('text').hidden = name !== 'text';
  // On the Summary tab, the page starts no new translations: the summary
  // is the only AI request. Back on the Text tab, translation goes on.
  send('tab', { tab: name });
  showLibraryButton();
  if (name === 'guide') scheduleGuide(0);
  else document.querySelector('.block.reading')?.scrollIntoView({ block: 'center' });
}

document.querySelector('.tabs').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-tab]');
  if (button) showTab(button.dataset.tab);
});

// "Add to library" is for the Text tab, with an article; "Send book to
// library" for the Text tab, on an O'Reilly book.
function showLibraryButton() {
  const show = tab === 'text' && found;
  $('toLibrary').hidden = !show;
  if (!show) library.close();
  const book = tab === 'text' && !!oreillyBook;
  $('toImport').hidden = !book;
  if (!book) importer.close();
}

// ---------- guide ----------

// Translations arriving change the blocks, not the article: it is known by
// its original text.
function setArticle(list) {
  blocks = list;
  const key = list.length ? hashText(list.map((b) => b.text).join('\n')) : '';
  if (key === articleKey) return;
  articleKey = key;
  library.refresh();
  renderGuide();
  scheduleGuide();
}

// The summary is made when the Summary tab shows, once the article has
// settled (a page can still be adding to it).
function scheduleGuide(delay = 1000) {
  clearTimeout(guideTimer);
  if (tab !== 'guide' || !articleKey || guides.has(articleKey)) return;
  guideTimer = setTimeout(() => makeGuide(false), delay);
}

async function makeGuide(fresh) {
  const key = articleKey;
  if (!key) return;
  guides.set(key, { status: 'loading' });
  renderGuide();
  const res = await request({ type: 'guide', fresh, ...article() });
  guides.set(key, res.ok ? { status: 'done', guide: res.result } : { status: 'error', error: res.error });
  if (key === articleKey) renderGuide();
}

function article() {
  return { title: articleTitle, book: articleBook, blocks: blocks.map((b) => ({ text: b.text, heading: !!b.heading })) };
}

async function request(msg) {
  try {
    return (await chrome.runtime.sendMessage(msg)) || { ok: false, error: 'No reply from the extension' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function renderGuide() {
  const entry = guides.get(articleKey);
  const status = $('guide-status');
  status.classList.toggle('error', entry?.status === 'error');
  if (!articleKey) status.textContent = 'No article on this page yet.';
  else if (!entry || entry.status === 'loading') status.textContent = 'Reading the article to summarize it...';
  else if (entry.status === 'error') status.textContent = entry.error;
  else status.textContent = '';
  $('regenerate').hidden = !entry || entry.status === 'loading';
  const content = $('guide-content');
  content.replaceChildren();
  const guide = entry?.status === 'done' ? entry.guide : null;
  if (!guide) return;
  for (const text of guide.summary.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)) {
    content.appendChild(document.createElement('p')).textContent = text;
  }
}

$('regenerate').addEventListener('click', () => makeGuide(true));

function hashText(text) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

renderGuide();
