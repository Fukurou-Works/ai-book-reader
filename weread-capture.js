// WeRead keeps chapter text encrypted and draws book pages on a canvas. To lay
// a chapter out, it puts the decrypted HTML in #preRenderContent for a moment;
// this keeps a copy each time. Runs from document start, before WeRead does,
// in the same content-script world as reader.js, which calls wereadChapter().
const wereadCopies = []; // [{ html, text }], newest last
const WEREAD_KEEP = 6;

new MutationObserver((records) => {
  for (const r of records) {
    if (r.target.id !== 'preRenderContent' || !r.addedNodes.length) continue;
    const nodes = [...r.addedNodes];
    const html = nodes.map((n) => n.outerHTML ?? n.textContent).join('');
    const text = squash(nodes.map((n) => n.textContent).join(''));
    if (!text) continue;
    const old = wereadCopies.findIndex((c) => c.html === html);
    if (old >= 0) wereadCopies.splice(old, 1);
    wereadCopies.push({ html, text });
    if (wereadCopies.length > WEREAD_KEEP) wereadCopies.shift();
  }
}).observe(document, { childList: true, subtree: true });

// Reading that went on into a later chapter before WeRead's window title
// caught up: { title, from }, from being the window's chapter then.
let wereadAhead = null;

// The open chapter: the newest copy holding the chapter title from the window
// title ("Book - Chapter - Author - 微信读书"), since WeRead also lays out
// the next chapter ahead of time. Reading that went on is ahead of it until
// the window title changes.
function wereadChapter() {
  const shown = wereadTitles().chapter;
  if (wereadAhead && shown !== wereadAhead.from) wereadAhead = null;
  for (const title of [wereadAhead?.title, shown]) {
    const match = title && wereadCopies.findLast((c) => c.text.includes(squash(title)));
    if (match) return match.html;
  }
  return wereadAhead ? '' : wereadCopies.at(-1)?.html || '';
}

// Moves reading on to the next chapter in WeRead's table of contents. False
// when there is none, or it is locked.
function wereadGoNext() {
  const items = [...document.querySelectorAll('.readerCatalog_list_item')];
  const current = squash(wereadAhead?.title || wereadTitles().chapter);
  const i = items.findIndex((li) => squash(li.querySelector('.readerCatalog_list_item_title_text')?.textContent || '') === current);
  const next = items[i + 1];
  if (i < 0 || !next || next.matches('.readerCatalog_list_item_disabled')) return false;
  const title = next.querySelector('.readerCatalog_list_item_title_text').textContent.trim();
  wereadAhead = { title, from: wereadAhead?.from ?? wereadTitles().chapter };
  return true;
}

// Whether WeRead has laid out the next chapter's text yet.
function wereadHasChapter(title) {
  return wereadCopies.some((c) => c.text.includes(squash(title)));
}

function wereadTitles() {
  const parts = document.title.split(' - ');
  return parts.length >= 4 ? { book: parts[0], chapter: parts.slice(1, -2).join(' - ') } : { book: '', chapter: '' };
}

function squash(text) {
  return text.replace(/\s+/g, '');
}

// The characters on the book pages, from weread-canvas.js (in WeRead's own
// world): [{ index, glyphs: [[text, x, y, w, h]] }], one per page canvas.
let wereadPages = [];

addEventListener('message', (event) => {
  if (event.source !== window || event.data?.source !== 'air-weread-canvas') return;
  wereadPages = event.data.pages;
  if (typeof markOnPage === 'function') markOnPage();
});

function wereadPageGlyphs() {
  return wereadPages;
}
