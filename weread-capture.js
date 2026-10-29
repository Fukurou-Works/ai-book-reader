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

// The open chapter: the newest copy holding the chapter title from the window
// title ("Book - Chapter - Author - 微信读书"), since WeRead also lays out
// the next chapter ahead of time.
function wereadChapter() {
  const chapter = squash(wereadTitles().chapter);
  const match = chapter && wereadCopies.findLast((c) => c.text.includes(chapter));
  return (match || wereadCopies.at(-1))?.html || '';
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
