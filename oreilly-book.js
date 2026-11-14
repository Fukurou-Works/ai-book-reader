// O'Reilly: lets the side panel read a whole book's files the way this page
// does, signed in, so oreilly-import.js can send the book to Fukurou Library.
// The requests go from this page (same site, the page's own sign-in), not
// from the extension. Answers only the extension's own messages:
//   { type: 'oreilly-book' }               -> { id, url, title } of the book open here, or { id: '' }
//   { type: 'oreilly-fetch', url, as }     -> { data, contentType }, data as parsed JSON ('json'),
//                                             text ('text') or base64 ('bytes'); { error, status } if it fails
(() => {
  if (window.__fwOreillyBook) return;
  window.__fwOreillyBook = true;

  // /library/view/<name>/<id>/..., or /library/cover/<id>/
  function bookId() {
    const m = location.pathname.match(/^\/library\/view\/[^/]+\/([^/]+)/) || location.pathname.match(/^\/library\/cover\/([^/]+)/);
    return m ? decodeURIComponent(m[1]) : '';
  }

  async function get(url, as) {
    const target = new URL(url, location.href);
    if (target.protocol !== 'https:') throw new Error('Only https addresses can be read.');
    const res = await fetch(target.href, { credentials: target.origin === location.origin ? 'include' : 'omit' });
    if (!res.ok) {
      const err = new Error(`O'Reilly answered ${res.status} for ${target.pathname}.`);
      err.status = res.status;
      throw err;
    }
    const contentType = res.headers.get('content-type') || '';
    if (as === 'json') return { data: await res.json(), contentType };
    if (as === 'text') return { data: await res.text(), contentType };
    const blob = await res.blob();
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    return { data: dataUrl.slice(dataUrl.indexOf(',') + 1), contentType: contentType || blob.type };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type === 'oreilly-book') {
      reply({ id: bookId(), url: location.href, title: document.title });
      return false;
    }
    if (msg?.type !== 'oreilly-fetch') return false;
    get(msg.url, msg.as).then(reply, (err) => reply({ error: err.message || 'The request failed.', status: err.status || 0 }));
    return true; // answers later
  });
})();
