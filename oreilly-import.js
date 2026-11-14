// Sends the O'Reilly book open in the tab, whole, to Fukurou Library: its
// chapters, pictures and cover, packed as an EPUB file (epub-writer.js) and
// uploaded through the user's import link (made in Fukurou Library: Library,
// From O'Reilly; good for 24 hours). The library then converts it like any
// EPUB. The book's files are read by the O'Reilly page itself
// (oreilly-book.js), signed in, from the same addresses its reader uses.
// The import link is kept in chrome.storage.local, one for the extension.
//
// OreillyImport.bookOf(tabId) -> { id, url, title } when the tab shows an
// O'Reilly book, else null.
// OreillyImport.panel(element, { tabId() }) fills the element with the panel.
const OreillyImport = (() => {
  const KEY = 'libraryImportLink';
  const SITE = 'https://learning.oreilly.com/';
  const API = `${SITE}api/v2/`;
  const CHAPTER_TRIES = 3;
  const PAUSE_MS = 250; // between O'Reilly requests, to go at a reader's pace
  const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg' };

  // ---------- the O'Reilly page ----------

  async function ask(tabId, msg) {
    let res;
    try {
      res = await chrome.tabs.sendMessage(tabId, msg, { frameId: 0 });
    } catch {
      throw new Error('AI Book Reader can\'t reach the O\'Reilly page. Reload the page, then try again.');
    }
    if (!res) throw new Error('The O\'Reilly page did not answer. Reload it, then try again.');
    if (res.error) {
      const err = new Error(res.error);
      err.status = res.status;
      throw err;
    }
    return res;
  }

  async function bookOf(tabId) {
    const res = await ask(tabId, { type: 'oreilly-book' }).catch(() => null);
    return res?.id ? res : null;
  }

  const fetchJson = (tabId, url) => ask(tabId, { type: 'oreilly-fetch', url, as: 'json' }).then((r) => r.data);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function signInError(err) {
    if (err.status === 401 || err.status === 403) {
      return new Error(`O'Reilly answered ${err.status}. Make sure you are signed in on the O'Reilly page (reload it), then try again.`);
    }
    return err;
  }

  // The book's details, as O'Reilly's reader gets them.
  async function details(tabId, id) {
    let data;
    try {
      data = await fetchJson(tabId, `${API}epubs/urn:orm:book:${encodeURIComponent(id)}/`);
    } catch (err) {
      if (err.status === 404) throw new Error('O\'Reilly has no book with this address.');
      throw signInError(err);
    }
    const authors = (Array.isArray(data.authors) ? data.authors.map((a) => (typeof a === 'string' ? a : a?.name)) : [data.author]).filter(Boolean);
    const publisher = Array.isArray(data.publishers) ? data.publishers[0]?.name : data.publisher;
    return {
      id,
      title: String(data.title || '').trim() || `O'Reilly book ${id}`,
      authors,
      publisher: publisher || '',
      language: /^[a-z]{2,3}(-[\w]+)?$/i.test(data.language || '') ? data.language : 'en',
      cover: data.cover || data.cover_url || '',
      url: `${SITE}library/view/-/${encodeURIComponent(id)}/`,
    };
  }

  // The book's files in reading order: [{ title, url }].
  async function chapterList(tabId, id) {
    const out = [];
    let next = `${API}epub-chapters/?epub_identifier=urn:orm:book:${encodeURIComponent(id)}`;
    for (let page = 0; next && page < 100; page++) {
      let data;
      try {
        data = await fetchJson(tabId, next);
      } catch (err) {
        throw signInError(err);
      }
      const results = Array.isArray(data) ? data : data.results || [];
      for (const item of results) {
        if (item?.content_url) out.push({ title: String(item.title || '').trim(), url: new URL(item.content_url, SITE).href });
      }
      next = Array.isArray(data) ? null : data.next;
      if (next) await sleep(PAUSE_MS);
    }
    if (!out.length) throw new Error('O\'Reilly sent no chapters for this book.');
    return out;
  }

  async function chapterHtml(tabId, url) {
    for (let tries = 1; ; tries++) {
      try {
        const res = await ask(tabId, { type: 'oreilly-fetch', url, as: 'text' });
        if (/json/i.test(res.contentType)) return JSON.parse(res.data).content || '';
        return res.data;
      } catch (err) {
        if (err.status === 401 || err.status === 403 || err.status === 404 || tries >= CHAPTER_TRIES) throw signInError(err);
        await sleep(1000 * tries);
      }
    }
  }

  // ---------- pages ----------

  const IMAGE_MARK = (n) => `fw-image-${String(n).padStart(5, '0')}`;

  // A chapter's markup for the EPUB: its own content, pictures marked to be
  // swapped for their files once downloaded (pictures: address -> mark),
  // links to the book's other chapters pointing at their pages.
  function pageBody(html, baseUrl, pictures, pageFiles) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const root = doc.getElementById('sbo-rt-content') || doc.body;
    for (const el of root.querySelectorAll('script, style, link, meta, iframe, object, embed, form, noscript')) el.remove();
    const mark = (src) => {
      let url;
      try {
        url = new URL(src, baseUrl).href;
      } catch {
        return '';
      }
      if (!pictures.has(url)) pictures.set(url, IMAGE_MARK(pictures.size + 1));
      return pictures.get(url);
    };
    for (const img of root.querySelectorAll('img')) {
      img.removeAttribute('srcset');
      const src = img.getAttribute('src');
      if (src && !src.startsWith('data:')) img.setAttribute('src', mark(src));
    }
    // Pictures inside SVG.
    for (const image of root.querySelectorAll('image')) {
      const xlink = image.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
      const src = image.getAttribute('href') || xlink;
      if (!src || src.startsWith('data:')) continue;
      if (xlink) image.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', mark(src));
      else image.setAttribute('href', mark(src));
    }
    for (const a of root.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href');
      if (href.startsWith('#')) continue;
      try {
        const url = new URL(href, baseUrl);
        const file = pageFiles.get(url.origin + url.pathname);
        a.setAttribute('href', file ? file + url.hash : url.href);
      } catch {
        a.removeAttribute('href');
      }
    }
    const xml = new XMLSerializer();
    return root === doc.body ? [...root.childNodes].map((n) => xml.serializeToString(n)).join('') : xml.serializeToString(root);
  }

  function base64Bytes(text) {
    const bin = atob(text);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  // The picture's type, from its first bytes, else from what the server said.
  function imageType(bytes, said) {
    const head = (...b) => b.every((v, i) => bytes[i] === v);
    if (head(0xff, 0xd8, 0xff)) return 'image/jpeg';
    if (head(0x89, 0x50, 0x4e, 0x47)) return 'image/png';
    if (head(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
    if (head(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45) return 'image/webp';
    const type = String(said || '').split(';')[0].trim().toLowerCase();
    if (type === 'image/svg+xml' || /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/.test(new TextDecoder().decode(bytes.subarray(0, 300)))) return 'image/svg+xml';
    return IMAGE_TYPES[type] ? type : '';
  }

  async function picture(tabId, url) {
    const res = await ask(tabId, { type: 'oreilly-fetch', url, as: 'bytes' });
    const data = base64Bytes(res.data);
    const type = imageType(data, res.contentType);
    return type ? { data, type } : null;
  }

  // Runs fn on each item, `width` at a time.
  async function each(items, width, fn) {
    let next = 0;
    const lane = async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i], i);
      }
    };
    await Promise.all(Array.from({ length: Math.min(width, items.length) }, lane));
  }

  /**
   * The whole book as an EPUB Blob. progress(text, done, total) reports;
   * stopped() is checked between requests.
   */
  async function collect(tabId, id, progress, stopped) {
    const check = () => {
      if (stopped()) throw new Error('Stopped.');
    };
    progress('Getting the book\'s details...', 0, 1);
    const book = await details(tabId, id);
    check();
    const list = await chapterList(tabId, id);
    const pageFiles = new Map(list.map((c, i) => {
      const u = new URL(c.url);
      return [u.origin + u.pathname, `p${String(i + 1).padStart(4, '0')}.xhtml`];
    }));

    const pictures = new Map(); // address -> mark
    const pages = [];
    let failed = 0;
    for (let i = 0; i < list.length; i++) {
      check();
      progress(`Chapter ${i + 1} of ${list.length}: ${list[i].title || '...'}`, i, list.length);
      let html;
      try {
        html = await chapterHtml(tabId, list[i].url);
      } catch (err) {
        if (err.status === 401 || err.status === 403) throw err;
        failed++;
        continue;
      }
      const file = pageFiles.get(new URL(list[i].url).origin + new URL(list[i].url).pathname);
      pages.push({ file, title: list[i].title || `Part ${i + 1}`, body: pageBody(html, list[i].url, pictures, pageFiles) });
      await sleep(PAUSE_MS);
    }
    if (!pages.length) throw new Error('None of the book\'s chapters could be read.');

    // The cover page, when O'Reilly gives no cover of its own: the first page,
    // a picture alone (or with a few words, or titled Cover).
    const firstMarks = [...new Set(pages[0].body.match(/fw-image-\d{5}/g) || [])];
    const firstWords = pages[0].body.replace(/<[^>]*>/g, '').replace(/\s+/g, '').length;
    const coverMark = firstMarks.length === 1 && (firstWords < 40 || /cover/i.test(pages[0].title)) ? firstMarks[0] : '';

    const images = [];
    const files = new Map(); // mark -> file name
    const marks = [...pictures.entries()];
    let done = 0;
    await each(marks, 4, async ([url, mark]) => {
      check();
      try {
        const img = await picture(tabId, url);
        if (img) {
          const file = `images/${mark.replace('fw-image-', 'i')}.${IMAGE_TYPES[img.type]}`;
          images.push({ file, ...img });
          files.set(mark, file);
        }
      } catch {}
      done++;
      progress(`Pictures: ${done} of ${marks.length}`, done, marks.length);
    });
    check();
    const missingPictures = marks.length - files.size;
    // Pictures that could not be downloaded keep their O'Reilly address.
    const addressOf = new Map(marks.map(([url, mark]) => [mark, url]));
    for (const p of pages) p.body = p.body.replace(/fw-image-\d{5}/g, (mark) => EpubWriter.esc(files.get(mark) || addressOf.get(mark)));
    images.sort((a, b) => a.file.localeCompare(b.file));

    let cover = null;
    if (book.cover) {
      const img = await picture(tabId, new URL(book.cover, SITE).href).catch(() => null);
      if (img && img.type !== 'image/svg+xml') cover = { file: `images/cover.${IMAGE_TYPES[img.type]}`, ...img };
    }
    if (!cover && files.has(coverMark)) {
      // The same file, marked as the cover; the library takes it off the page.
      const at = images.findIndex((img) => img.file === files.get(coverMark) && img.type !== 'image/svg+xml');
      if (at >= 0) cover = images.splice(at, 1)[0];
    }
    progress('Packing the book...', 1, 1);
    const blob = await EpubWriter.build({
      id: `urn:orm:book:${id}`,
      title: book.title,
      authors: book.authors,
      language: book.language,
      publisher: book.publisher,
      pages,
      images,
      cover,
    });
    return { book, blob, chapters: pages.length, failed, pictures: images.length + (cover ? 1 : 0), cover: !!cover, missingPictures };
  }

  // ---------- Fukurou Library ----------

  async function savedLink() {
    return (await chrome.storage.local.get(KEY))[KEY] || '';
  }

  // An import link: https://<api>/import/<43-character token>
  function parseLink(text) {
    let url;
    try {
      url = new URL(String(text).trim());
    } catch {
      throw new Error('That is not a link. Copy the import link from Fukurou Library (Library, From O\'Reilly).');
    }
    if (url.protocol !== 'https:' || !/\/import\/[\w-]{43}$/.test(url.pathname)) {
      throw new Error('That is not an import link. Copy it from Fukurou Library (Library, From O\'Reilly).');
    }
    return url.origin + url.pathname;
  }

  // Access to the library's address. Must come first in a click handler, so
  // the click still counts; asks only the first time.
  function requestAccess(link) {
    return chrome.permissions.request({ origins: [`${new URL(link).origin}/*`] }).catch(() => false);
  }

  async function call(url, method, body) {
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: body ? { 'content-type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new Error('Could not reach Fukurou Library. Check your connection and try again.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.message || `Fukurou Library answered ${res.status}.`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function upload(url, headers, blob, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', url);
      for (const [k, v] of Object.entries(headers || {})) xhr.setRequestHeader(k, v);
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`The upload failed (${xhr.status}).`)));
      xhr.onerror = () => reject(new Error('The upload failed. Check your connection and try again.'));
      xhr.send(blob);
    });
  }

  function fileName(title) {
    const name = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150);
    return `${name || 'book'}.epub`;
  }

  function timeLeft(until) {
    const min = Math.max(0, Math.round((Date.parse(until) - Date.now()) / 60000));
    return min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`;
  }

  // ---------- the panel ----------

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  function panel(root, source) {
    let link = '';
    let info = null; // { expiresAt, maxBytes, booksLeft } from the link
    let target = null; // { id, url, title } of the book in the tab
    let busy = false;
    let stop = false;

    const status = el('p', { className: 'library-status' });
    const setStatus = (text, isError = false) => {
      status.textContent = text;
      status.classList.toggle('error', isError);
    };

    // ---- step 1: the link ----
    const linkInput = el('input', { type: 'url', placeholder: 'https://.../import/...', autocomplete: 'off' });
    const saveLink = el('button', { type: 'button', className: 'primary', textContent: 'Use this link' });
    const cancelLink = el('button', { type: 'button', textContent: 'Cancel' });
    const linkForm = el(
      'div',
      { className: 'library-step' },
      el('p', {
        className: 'library-hint',
        textContent: 'Paste your import link from Fukurou Library: on the Library page, click From O\'Reilly, then Make an import link. A link works for 24 hours.',
      }),
      linkInput,
      el('div', { className: 'library-buttons' }, saveLink, cancelLink),
    );

    // ---- step 2: the book ----
    const about = el('p', { className: 'library-hint' });
    const changeLink = el('button', { type: 'button', className: 'library-link-button', textContent: 'Change link' });
    const bar = el('progress', { max: 1, value: 0 });
    bar.hidden = true;
    const send = el('button', { type: 'button', className: 'primary', textContent: 'Send book' });
    const stopButton = el('button', { type: 'button', textContent: 'Stop' });
    const close = el('button', { type: 'button', textContent: 'Close' });
    stopButton.hidden = true;
    const sendForm = el(
      'div',
      { className: 'library-step' },
      el('div', { className: 'library-target' }, about, changeLink),
      bar,
      el('div', { className: 'library-buttons' }, send, stopButton, close),
    );

    root.replaceChildren(linkForm, sendForm, status);

    function showLinkForm(message = '', isError = false) {
      linkForm.hidden = false;
      sendForm.hidden = true;
      cancelLink.hidden = !info;
      linkInput.value = '';
      setStatus(message, isError);
      linkInput.focus();
    }

    function showSendForm() {
      linkForm.hidden = true;
      sendForm.hidden = false;
      about.textContent = target
        ? `Sends "${target.title}", the whole book with its pictures, to Fukurou Library as a new book. The import link works for another ${timeLeft(info.expiresAt)}.`
        : 'Open a book on learning.oreilly.com to send it.';
      send.disabled = !target;
      setStatus('');
    }

    function setBusy(on) {
      busy = on;
      send.hidden = on;
      stopButton.hidden = !on;
      stopButton.disabled = false;
      close.disabled = on;
      changeLink.disabled = on;
      bar.hidden = !on;
    }

    // The book in the tab, with its title from O'Reilly.
    async function findBook() {
      const tabId = source.tabId();
      const found = tabId ? await bookOf(tabId) : null;
      if (!found) return null;
      const book = await details(tabId, found.id);
      return { ...found, title: book.title };
    }

    async function open() {
      if (busy) return;
      root.hidden = false;
      link = await savedLink();
      linkForm.hidden = true;
      sendForm.hidden = true;
      setStatus('Checking the book and the import link...');
      try {
        target = await findBook();
      } catch (err) {
        target = null;
        setStatus(err.message, true);
        return;
      }
      if (!link) return showLinkForm();
      try {
        info = await call(link, 'GET');
        showSendForm();
      } catch (err) {
        info = null;
        showLinkForm(err.message, true);
      }
    }

    saveLink.addEventListener('click', async () => {
      let next;
      try {
        next = parseLink(linkInput.value);
      } catch (err) {
        return setStatus(err.message, true);
      }
      if (!(await requestAccess(next))) return setStatus('Access to Fukurou Library is needed to send books to it.', true);
      saveLink.disabled = true;
      setStatus('Checking the import link...');
      try {
        info = await call(next, 'GET');
        link = next;
        await chrome.storage.local.set({ [KEY]: link });
        showSendForm();
      } catch (err) {
        setStatus(err.message, true);
      } finally {
        saveLink.disabled = false;
      }
    });
    linkInput.addEventListener('keydown', (event) => event.key === 'Enter' && saveLink.click());
    cancelLink.addEventListener('click', () => (info ? showSendForm() : (root.hidden = true)));
    changeLink.addEventListener('click', () => showLinkForm());
    close.addEventListener('click', () => (root.hidden = true));
    stopButton.addEventListener('click', () => {
      stop = true;
      stopButton.disabled = true;
      setStatus('Stopping...');
    });

    send.addEventListener('click', async () => {
      if (busy || !target) return;
      if (!(await requestAccess(link))) return setStatus('Access to Fukurou Library is needed to send books to it.', true);
      const tabId = source.tabId();
      stop = false;
      setBusy(true);
      try {
        // The link may have run out since the panel opened.
        info = await call(link, 'GET');
        if (!info.booksLeft) throw new Error('This import link can\'t add more books. Make a new one in Fukurou Library.');
        const progress = (text, done, total) => {
          setStatus(text);
          bar.value = total ? done / total : 0;
        };
        const result = await collect(tabId, target.id, progress, () => stop);
        if (result.blob.size > info.maxBytes) {
          throw new Error(`The book is ${Math.ceil(result.blob.size / 1048576)} MB, more than Fukurou Library takes (${Math.floor(info.maxBytes / 1048576)} MB).`);
        }
        setStatus('Sending the book to Fukurou Library...');
        const created = await call(`${link}/books`, 'POST', {
          fileName: fileName(result.book.title),
          fileSize: result.blob.size,
          title: result.book.title,
          author: result.book.authors.join(', '),
          origin: { name: 'O\'Reilly', url: result.book.url },
        });
        await upload(created.uploadUrl, created.uploadHeaders, result.blob, (part) => {
          bar.value = part;
          setStatus(`Uploading: ${Math.round(part * 100)}%`);
        });
        await call(`${link}/books/${created.bookId}/uploaded`, 'POST');
        const notes = [
          result.failed ? `${result.failed} chapter${result.failed === 1 ? '' : 's'} could not be read` : '',
          result.missingPictures ? `${result.missingPictures} picture${result.missingPictures === 1 ? '' : 's'} could not be downloaded` : '',
          result.cover ? '' : 'no cover picture was found',
        ].filter(Boolean);
        setStatus(
          `Sent "${result.book.title}": ${result.chapters} chapters, ${result.pictures} pictures. Fukurou Library is converting it now; it shows up in your library.` +
            (notes.length ? ` (${notes.join('; ')}.)` : ''),
          false,
        );
      } catch (err) {
        if (err.status === 404 || err.status === 410) {
          setBusy(false);
          info = null;
          return showLinkForm(err.message, true);
        }
        setStatus(err.message, true);
      } finally {
        setBusy(false);
      }
    });

    root.hidden = true;
    return {
      open,
      toggle: () => (root.hidden ? open() : !busy && (root.hidden = true)),
      // Hidden only when nothing is being sent.
      close: () => !busy && (root.hidden = true),
      get isOpen() {
        return !root.hidden;
      },
    };
  }

  return { bookOf, panel, parseLink, imageType };
})();
