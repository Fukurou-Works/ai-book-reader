// WeRead keeps chapter text encrypted and draws book pages on a canvas. To lay
// a chapter out, it puts the decrypted HTML in #preRenderContent for a moment;
// this keeps a copy each time. Runs from document start, before WeRead does,
// in the same content-script world as reader.js, which calls wereadChapter().
const wereadCopies = []; // [{ html, text, heads }], newest last
const WEREAD_KEEP = 6;
const HEADINGS = 'h1, h2, h3, h4, h5, h6';

new MutationObserver((records) => {
  for (const r of records) {
    if (r.target.id !== 'preRenderContent' || !r.addedNodes.length) continue;
    const nodes = [...r.addedNodes];
    const html = nodes.map((n) => n.outerHTML ?? n.textContent).join('');
    const text = squash(nodes.map((n) => n.textContent).join(''));
    if (!text) continue;
    const heads = nodes
      .filter((n) => n.nodeType === Node.ELEMENT_NODE)
      .flatMap((n) => [...(n.matches(HEADINGS) ? [n] : []), ...n.querySelectorAll(HEADINGS)])
      .map((h) => squash(h.textContent))
      .filter(Boolean);
    const old = wereadCopies.findIndex((c) => c.html === html);
    if (old >= 0) wereadCopies.splice(old, 1);
    wereadCopies.push({ html, text, heads });
    if (wereadCopies.length > WEREAD_KEEP) wereadCopies.shift();
  }
}).observe(document, { childList: true, subtree: true });

// Reading that went on into a later chapter before WeRead's window title
// caught up: { title, at, from }, at being its place in the table of contents
// and from the window's chapter then.
let wereadAhead = null;
let wereadOpen = null; // the copy wereadChapter last gave

// The open chapter: the newest copy of the chapter the pages show, since WeRead
// also lays out the next chapter ahead of time. Reading that went on is ahead
// of it until the pages show another chapter.
function wereadChapter() {
  const titles = wereadShownTitles();
  if (wereadAhead && titles[0] !== wereadAhead.from) wereadAhead = null;
  wereadOpen = null;
  for (const title of [wereadAhead?.title, ...titles]) {
    wereadOpen = title && wereadCopy(title);
    if (wereadOpen) return wereadOpen.html;
  }
  if (!wereadAhead) wereadOpen = wereadCopies.at(-1) || null;
  return wereadOpen?.html || '';
}

// The title of the chapter the pages show, best first: the one over the left
// page (WeRead leaves it out on some pages), the table of contents' selected
// item, and the window title's, which can't always be told from the book's
// title and author.
function wereadShownTitles() {
  const text = (el) => el?.textContent.trim() || '';
  return [
    text(document.querySelector('.renderTargetPageInfo_header_chapterTitle')),
    text(document.querySelector('.readerCatalog_list_item_selected .readerCatalog_list_item_title_text')),
    wereadTitles().chapter,
  ].filter(Boolean);
}

// The newest copy of a chapter. Titles like "二" or "拍卖" turn up in the text
// of other chapters, so one with the title as a heading, or at the start of
// its text, comes first.
function wereadCopy(title) {
  const t = squash(title);
  return (
    wereadCopies.findLast((c) => c.heads.includes(t)) ||
    wereadCopies.findLast((c) => c.heads.join('').includes(t)) ||
    wereadCopies.findLast((c) => c.text.slice(0, t.length + 20).includes(t)) ||
    wereadCopies.findLast((c) => c.text.includes(t))
  );
}

// Moves reading on to the next chapter in WeRead's table of contents. False
// when there is none, or it is locked.
function wereadGoNext() {
  const items = [...document.querySelectorAll('.readerCatalog_list_item')];
  const name = (li) => li.querySelector('.readerCatalog_list_item_title_text')?.textContent.trim() || '';
  // The open item, by its place: books repeat titles ("二" in every volume).
  let i = wereadAhead?.at ?? items.findIndex((li) => li.matches('.readerCatalog_list_item_selected'));
  const shown = wereadShownTitles();
  if (i < 0) i = items.findIndex((li) => shown.some((t) => squash(name(li)) === squash(t)));
  if (i < 0) return false;
  // A volume and its first chapter can be the same text (卷一 and 一).
  let next = i + 1;
  while (items[next] && wereadOpen?.heads.includes(squash(name(items[next])))) next++;
  const li = items[next];
  if (!li || li.matches('.readerCatalog_list_item_disabled')) return false;
  wereadAhead = { title: name(li), at: next, from: wereadAhead?.from ?? shown[0] };
  return true;
}

// Whether WeRead has laid out the next chapter's text yet.
function wereadHasChapter(title) {
  const copy = wereadCopy(title);
  return !!copy && copy !== wereadOpen;
}

// Reading that went on into the next chapter, given up: the open chapter is
// the window's again.
function wereadStayHere() {
  wereadAhead = null;
}

// The window title is "Book - Chapter - Author - 微信读书", or "Book - Author -
// 微信读书" before a chapter is open. A book's title can have " - " in it too
// ("Ron Chernow - Titan"), so it is taken whole from WeRead's top bar.
function wereadTitles() {
  const parts = document.title.split(' - ').slice(0, -1);
  const top = squash(document.querySelector('.readerTopBar_title_link')?.textContent || '');
  let n = 1;
  for (let k = 1; k < parts.length; k++) {
    if (squash(parts.slice(0, k).join(' - ')) === top) n = k;
  }
  if (parts.length < 2) return { book: '', chapter: '' };
  return { book: parts.slice(0, n).join(' - '), chapter: parts.slice(n, -1).join(' - ') };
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
  if (typeof pagesDrawn === 'function') pagesDrawn();
});

function wereadPageGlyphs() {
  return wereadPages;
}
