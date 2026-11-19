// PDFs and EPUBs. Chrome shows a PDF in its own viewer, which extensions
// can't reach, and an EPUB only in a reader page (like Bibi) that draws it in
// its own way, so the side panel reads the file itself: it downloads it,
// takes its text (PDF.js and pdf-text.js for a PDF, epub.js for an EPUB), and
// does here what reader.js does on a web page: translates the open section
// block by block, reads it aloud, and goes on into the next section. It also
// translates the whole book into a text or Markdown file (createExport).
// sidepanel.js talks to it as it talks to reader.js, through an object that
// works like a port (BookReader.open).

const BookReader = (() => {
  const LIB = 'lib/pdfjs/';
  const BATCH_COUNT = 20;
  const BATCH_CHARS = 3000;
  const MAX_BATCHES = 3; // translation requests in flight
  const AHEAD = 2; // voice clips prepared ahead of the one playing
  const MAX_CLIPS = 30;
  const CACHE_CHAPTERS = 30;
  const MAX_PLACES = 50; // books whose reading place is remembered
  const KEEP_DOCS = 2; // books kept open, so going back to a tab is quick
  const FIRST_TEXT_SEARCH = 12; // sections looked at for where the text starts
  const MAX_BOOKS = 5; // books whose whole translation is kept (made for a download)
  // Changing these needs new translations; changing these others, new clips.
  const RESET_KEYS = ['provider', 'baseUrl', 'apiKey', 'model', 'targetLang'];
  const REVOICE_KEYS = ['speechRate', 'voiceByLang', 'azureRegion', 'azureKey', 'azureEndpoint'];
  // Changing these makes a whole book's translation another one.
  const BOOK_KEYS = ['provider', 'model', 'targetLang'];

  // url -> { job: Promise<book>, status, watchers }: a download goes on when
  // the tab is left, and the next look at the tab waits for it. A book is
  // { kind: 'pdf' | 'epub', title, sections: [{ title, level }],
  // blocks(k): Promise<[{ text, heading }]>, destroy() }.
  const docs = new Map();
  // url -> the text file of the book's whole translation being made, see
  // createExport. It goes on when the tab is left, while the panel is open.
  const wholeBooks = new Map();
  let pdfjs = null;

  // The address of the PDF or EPUB the tab shows, or ''. Chrome keeps a
  // PDF's address, so most end in .pdf; for others the popup checks the page
  // type and notes the tab. An EPUB is shown by a reader page: the popup
  // finds its file, or this does when the page's address names an EPUB (like
  // ?book=name.epub) and the site is allowed.
  async function urlOf(tab) {
    if (!tab?.url) return '';
    if (isPdfUrl(tab.url)) return tab.url;
    const { pdfTabs = {}, epubTabs = {} } = await chrome.storage.session.get(['pdfTabs', 'epubTabs']);
    if (pdfTabs[tab.id] === tab.url) return tab.url;
    const noted = epubTabs[tab.id];
    if (noted?.page === withoutHash(tab.url)) return noted.url;
    if (!/\.epub/i.test(tab.url)) return '';
    const url = await findEpub(tab.id).catch(() => '');
    if (url) await noteEpubTab(tab, url);
    return url;
  }

  // tabId: the tab showing the book, which can download it for us.
  function open(url, tabId) {
    const listeners = [];
    let closed = false;
    const engine = createEngine(url, tabId, (msg) => {
      if (!closed) listeners.forEach((fn) => fn(msg));
    });
    return {
      name: 'book',
      url,
      postMessage: (msg) => closed || engine.receive(msg),
      onMessage: { addListener: (fn) => listeners.push(fn) },
      // The engine never goes away by itself.
      onDisconnect: { addListener() {} },
      disconnect() {
        closed = true;
        engine.close();
      },
    };
  }

  function createEngine(url, tabId, post) {
    const local = url.startsWith('file:');
    const origin = local ? '' : new URL(url).origin;
    let closed = false;
    let settings = null;
    let book = null; // see docs
    let label = /\.epub/i.test(url) ? 'EPUB' : 'PDF'; // what to call it, until it is open
    let message = ''; // what the panel shows while there is no text
    let access = ''; // 'permission' | 'file': what the panel must ask for
    let translateOn = false;
    // The panel's tab: on 'guide' (Summary), no new translations start.
    let panelTab = 'text';
    // { k, units: [{ text, heading }], ready, loaded, sameLang }
    let section = null;
    let gen = 0; // bumped per section, so late replies for an old one are dropped
    let memory = new Map(); // original text -> translation, this section
    let pending = new Map(); // original text -> batch promise
    let active = 0;
    let error = '';
    let saveTimer = null;
    let placeTimer = null;
    let view = 0; // the first block showing in the panel
    let scrollTo = -1; // a block the panel should show, sent once
    let reading = null; // { i, paused }
    let readGen = 0;
    let audioCtx = null;
    let source = null;
    const clips = new Map(); // text -> Promise<ArrayBuffer> (MP3)
    let sent = '';
    // The book's whole translation, being made for a text file: it shares
    // translations with the open section both ways.
    let whole = null;
    const watcher = {
      update: () => update(),
      known: (k) => (section?.k === k && !section.sameLang ? memory : null),
      translated(k, pairs) {
        if (section?.k !== k || section.sameLang) return;
        for (const [text, tr] of pairs) if (!memory.has(text)) memory.set(text, tr);
        update();
      },
    };
    watchWhole(wholeBooks.get(url) || null);

    const onStorage = (changes, area) => {
      if (area !== 'local' || !settings) return;
      const keys = Object.keys(changes).filter((k) => k in DEFAULT_SETTINGS);
      if (!keys.length) return;
      const reset = keys.some((k) => RESET_KEYS.includes(k));
      if (reset && saveTimer) saveCache();
      for (const k of keys) settings[k] = changes[k].newValue ?? DEFAULT_SETTINGS[k];
      if (keys.some((k) => REVOICE_KEYS.includes(k))) clips.clear();
      if (reset && section) enterSection(section.k, { at: view });
      update();
    };
    const onGranted = () => access === 'permission' && load();
    chrome.storage.onChanged.addListener(onStorage);
    chrome.permissions.onAdded.addListener(onGranted);
    init();

    async function init() {
      settings = await getSettings();
      translateOn = settings.autoTranslate;
      load();
    }

    function close() {
      closed = true;
      stopReading();
      if (saveTimer) saveCache();
      if (placeTimer) savePlace();
      gen++;
      whole?.unwatch(watcher);
      chrome.storage.onChanged.removeListener(onStorage);
      chrome.permissions.onAdded.removeListener(onGranted);
      audioCtx?.close();
    }

    // ---------- opening the book ----------

    async function load(data = null) {
      access = '';
      error = '';
      const entry = loadDoc(url, data, label, tabId);
      const watch = (text) => {
        message = text;
        update();
      };
      entry.watchers.add(watch);
      watch(entry.status);
      try {
        book = await entry.job;
        label = book.kind === 'epub' ? 'EPUB' : 'PDF';
      } catch (err) {
        if (closed) return;
        if (err.name === 'NoAccess') access = local ? 'file' : 'permission';
        message = access ? '' : err.message;
        return update();
      } finally {
        entry.watchers.delete(watch);
      }
      if (closed) return;
      message = '';
      const { pdfPlaces = {} } = await chrome.storage.local.get('pdfPlaces');
      const place = pdfPlaces[url];
      if (place && place.section < book.sections.length) return enterSection(place.section, { at: place.block });
      enterSection(await firstWithText());
    }

    // The first section with some reading in it: past the cover and title
    // pages.
    async function firstWithText() {
      const last = Math.min(book.sections.length, FIRST_TEXT_SEARCH);
      for (let k = 0; k < last; k++) {
        const blocks = await book.blocks(k);
        if (blocks.reduce((n, b) => n + b.text.length, 0) >= 200) return k;
      }
      return 0;
    }

    // ---------- sections ----------

    // at: the block to show first. play: read on from its start.
    async function enterSection(k, { at = -1, play: carry = false } = {}) {
      leaveSection();
      const g = gen;
      let loaded;
      section = { k, units: [], ready: false, loaded: new Promise((r) => (loaded = r)), sameLang: false };
      message = `Reading the text of "${book.sections[k].title}"...`;
      update();
      let units;
      try {
        units = await book.blocks(k);
      } catch (err) {
        if (g !== gen) return;
        message = `Could not read the text of this part: ${err.message}`;
        return update();
      }
      if (g !== gen) return;
      section.units = units;
      message = units.length ? '' : `There is no text in this part of the ${label}. It may be a picture${book.kind === 'pdf' ? ', like a scanned page' : ''}.`;
      view = Math.min(Math.max(at, 0), Math.max(units.length - 1, 0));
      scrollTo = view;
      // Reading goes on past sections without text.
      if (carry && !units.length && k + 1 < book.sections.length) return enterSection(k + 1, { play: true });
      update();
      savePlaceSoon();
      const [saved] = await Promise.all([loadCache(k), checkLanguage()]);
      loaded();
      if (g !== gen) return;
      for (const [text, tr] of Object.entries(saved)) if (!memory.has(text)) memory.set(text, tr);
      fillSameLang();
      section.ready = true;
      pump();
      update();
      if (carry && units.length) play(0);
    }

    function leaveSection() {
      stopReading();
      if (saveTimer) saveCache();
      section = null;
      gen++;
      memory = new Map();
      pending = new Map();
      active = 0;
      error = '';
    }

    // A book already in the target language is read as it is.
    async function checkLanguage() {
      const s = section;
      const sample = s.units.map((u) => u.text).join('\n').slice(0, 4000);
      if (sample.replace(/\s/g, '').length < 100) return;
      const lang = await send('detect', { text: sample }).catch(() => '');
      if (section === s) s.sameLang = isTargetLanguage(lang, settings.targetLang);
    }

    function fillSameLang() {
      if (section.sameLang) for (const u of section.units) memory.set(u.text, u.text);
    }

    // ---------- translation ----------

    function setTranslate(on) {
      translateOn = on;
      error = '';
      if (on && !settings.apiKey && section?.ready && !section.sameLang) error = 'Add your AI key in the extension settings first.';
      if (!on) stopReading();
      pump();
      update();
    }

    // Starts batches, nearest to where the reader is first.
    function pump() {
      if (!section?.ready || !translateOn || error || (panelTab === 'guide' && !reading)) return;
      while (active < MAX_BATCHES) {
        const i = nextUntranslated();
        if (i < 0) break;
        active++;
        startBatch(i);
      }
    }

    function nextUntranslated() {
      const units = section.units;
      const from = reading ? reading.i : view;
      for (let n = 0; n < units.length; n++) {
        const i = (from + n) % units.length;
        if (!memory.has(units[i].text) && !pending.has(units[i].text)) return i;
      }
      return -1;
    }

    function startBatch(from) {
      const g = gen;
      const units = section.units;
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
        book: url,
        title: book.title,
        chapter: book.sections[section.k].title,
        before: units.slice(Math.max(0, from - 3), from).map((u) => u.text),
        after: units.slice(last + 1, last + 3).map((u) => u.text),
      })
        .then((out) => {
          if (g !== gen || section.sameLang) return;
          texts.forEach((text, n) => memory.set(text, out[n]));
          saveSoon();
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

    // ---------- reading aloud ----------

    function togglePlay(from) {
      if (!section?.units.length) return;
      if (!reading) return play(Number.isInteger(from) ? from : view);
      reading.paused = !reading.paused;
      if (reading.paused) audioCtx?.suspend();
      else audioCtx?.resume();
      update();
    }

    async function play(from) {
      stopReading();
      if (!section?.units.length) return;
      // Resumed before any await, while the click in the panel still counts.
      audioCtx ||= new AudioContext();
      const resumed = audioCtx.resume();
      if (!translateOn) setTranslate(true);
      error = '';
      if (!settings.azureKey) {
        error = 'Add your Azure Speech key in the extension settings first.';
        return update();
      }
      pump();
      const g = ++readGen;
      reading = { i: Math.min(Math.max(from, 0), section.units.length - 1), paused: false };
      update();
      try {
        // Chrome plays sound only after a click in the panel (the keyboard
        // shortcut doesn't count until there has been one).
        await Promise.race([resumed, sleep(1000)]);
        if (audioCtx.state !== 'running') throw new Error('Click ▶ in the side panel to start reading.');
        await section.loaded;
        while (g === readGen && reading.i < section.units.length) {
          update();
          savePlaceSoon();
          for (let n = 1; n <= AHEAD; n++) prepare(reading.i + n).catch(() => {});
          const data = await prepare(reading.i);
          if (g !== readGen) return;
          if (data) await playClip(data, g);
          if (g !== readGen) return;
          reading.i++;
        }
        if (g !== readGen) return;
        if (section.k + 1 < book.sections.length) return enterSection(section.k + 1, { play: true });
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
      reading = null;
      try {
        source?.stop();
      } catch {}
      source = null;
      audioCtx?.resume();
      update();
    }

    // Resolves to the MP3 for block i, or null when there is nothing to read.
    async function prepare(i) {
      const u = section?.units[i];
      if (!u) return null;
      // Inline code comes in backticks.
      const say = (await ensureTranslated(u.text)).replace(/`([^`]+)`/g, '$1').trim();
      if (!say) return null;
      if (!clips.has(say)) {
        const job = send('speak', { text: say }).then(({ audio }) => Uint8Array.from(atob(audio), (c) => c.charCodeAt(0)).buffer);
        job.catch(() => clips.delete(say));
        clips.set(say, job);
        if (clips.size > MAX_CLIPS) clips.delete(clips.keys().next().value);
      }
      return clips.get(say);
    }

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

    // ---------- saved translations and place ----------

    function cacheKey(k) {
      return sectionKey(book.kind, url, k, settings);
    }

    // Saved while reading, or with the book's whole translation.
    async function loadCache(k) {
      const key = cacheKey(k);
      const part = bookPartKey(bookId(book.kind, url, settings), k);
      const got = await chrome.storage.local.get([key, part]);
      return { ...got[part], ...got[key] };
    }

    function saveSoon() {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveCache, 2000);
    }

    // Shares the last CACHE_CHAPTERS chapters with the web pages.
    async function saveCache() {
      clearTimeout(saveTimer);
      saveTimer = null;
      if (!section || !memory.size || section.sameLang) return;
      const key = cacheKey(section.k);
      const data = Object.fromEntries(memory);
      const { cacheIndex = [] } = await chrome.storage.local.get('cacheIndex');
      const index = [key, ...cacheIndex.filter((x) => x !== key)];
      const drop = index.splice(CACHE_CHAPTERS);
      await chrome.storage.local.set({ [key]: data, cacheIndex: index });
      if (drop.length) await chrome.storage.local.remove(drop);
    }

    function savePlaceSoon() {
      if (!placeTimer) placeTimer = setTimeout(savePlace, 1000);
    }

    // The section and block last read or looked at, so the book opens there
    // next time. (Kept under pdfPlaces, from before EPUBs.)
    async function savePlace() {
      clearTimeout(placeTimer);
      placeTimer = null;
      if (!section) return;
      const place = { section: section.k, block: reading ? reading.i : view, at: Date.now() };
      const { pdfPlaces = {} } = await chrome.storage.local.get('pdfPlaces');
      pdfPlaces[url] = place;
      const kept = Object.entries(pdfPlaces)
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, MAX_PLACES);
      await chrome.storage.local.set({ pdfPlaces: Object.fromEntries(kept) });
    }

    // ---------- the panel ----------

    function receive(msg) {
      if (msg.type === 'play') play(msg.index);
      if (msg.type === 'togglePlay') togglePlay(msg.from);
      if (msg.type === 'stop') stopReading();
      if (msg.type === 'toggleTranslate') setTranslate(!translateOn);
      if (msg.type === 'tab') {
        panelTab = msg.tab;
        pump();
        update();
      }
      if (msg.type === 'section' && book && msg.index >= 0 && msg.index < book.sections.length) {
        enterSection(msg.index, { play: !!reading && !reading.paused });
      }
      if (msg.type === 'view' && section?.k === msg.section && Number.isInteger(msg.index)) {
        view = msg.index;
        savePlaceSoon();
      }
      // Asked right from the click: Chrome allows it only during one.
      if (msg.type === 'allow' && origin) {
        chrome.permissions.request({ origins: [`${origin}/*`] }).then((granted) => granted && load(), () => {});
      }
      if (msg.type === 'file' && msg.data) load(new Uint8Array(msg.data));
      if (msg.type === 'export' && book) exportBook(msg.action, msg.format);
    }

    // ---------- the whole translation, as a text or Markdown file ----------

    function watchWhole(job) {
      whole?.unwatch(watcher);
      whole = job;
      job?.watch(watcher);
    }

    // action: 'start' (the ⤓ TXT and ⤓ MD buttons, format 'txt' or 'md'), or
    // one of the buttons the job shows. Once the book is done, the other
    // format comes at once from the same translations.
    function exportBook(action, format) {
      if (action !== 'start') return whole?.act(action);
      if (whole && !whole.closed) return whole.view().phase === 'done' && whole.act('again', format);
      const job = createExport(url, book, { ...settings }, format === 'md' ? 'md' : 'txt');
      wholeBooks.set(url, job);
      watchWhole(job);
      update();
    }

    function state() {
      const units = section?.units || [];
      return {
        found: !!section && units.length > 0,
        translateOn,
        total: units.length,
        translated: units.filter((u) => memory.has(u.text)).length,
        reading: reading ? { index: reading.i, paused: reading.paused } : null,
        sameLang: section?.sameLang ? settings.targetLang : '',
        error,
      };
    }

    function statusText(s) {
      if (error) return error;
      if (reading) return `Reading ${reading.i + 1} of ${s.total}${reading.paused ? ' (paused)' : ''}`;
      if (s.sameLang) return `Already in ${s.sameLang}`;
      if (translateOn && s.translated < s.total && panelTab === 'guide') return `Translated ${s.translated} of ${s.total} - paused while Summary shows`;
      if (translateOn && s.total) return s.translated < s.total ? `Translated ${s.translated} of ${s.total}` : 'All translated';
      return '';
    }

    // The blocks go only when they change; the rest, every time.
    function update() {
      if (closed || !settings) return;
      const s = state();
      const blocks = (section?.units || []).map((u) => ({
        text: u.text,
        tr: translateOn && !section.sameLang ? memory.get(u.text) || '' : '',
        heading: u.heading,
      }));
      const content = JSON.stringify({ k: section?.k, blocks });
      const msg = {
        type: 'state',
        state: { ...s, status: statusText(s), title: book?.title || fileName(url), book: url },
        doc: {
          kind: label.toLowerCase(),
          sections: book ? book.sections.map(({ title, level }) => ({ title, level })) : [],
          section: section ? section.k : -1,
          message: s.found ? '' : accessMessage() || message,
          access,
          host: origin && new URL(origin).host,
          export: whole && !whole.closed ? whole.view() : null,
        },
      };
      if (content !== sent) {
        msg.blocks = blocks;
        if (scrollTo >= 0 && blocks.length) {
          msg.scrollTo = scrollTo;
          scrollTo = -1;
        }
      }
      sent = content;
      post(msg);
    }

    function accessMessage() {
      if (access === 'permission') return `To read this ${label}, AI Book Reader needs your permission to download it from ${new URL(origin).host}.`;
      if (access === 'file') return `Chrome does not let AI Book Reader open files on your computer by itself. Choose the ${label} here, or turn on "Allow access to file URLs" for AI Book Reader in chrome://extensions.`;
      return '';
    }

    return { receive, close };
  }

  // ---------- saved translations ----------

  // A section's translations as reading saves them (shared with the web pages:
  // the last CACHE_CHAPTERS sections and pages)...
  function sectionKey(kind, url, k, s) {
    return `read3:${kind}:${url}#${k}:${s.targetLang}:${s.provider}:${s.model}`;
  }

  // ...and as a book's whole translation keeps them, section by section, for
  // the last MAX_BOOKS books (bookIndex).
  function bookId(kind, url, s) {
    return `${kind}:${s.targetLang}:${s.provider}:${s.model}:${url}`;
  }

  function bookPartKey(id, k) {
    return `book3:${k}:${id}`;
  }

  // ---------- the whole translation, as a text or Markdown file ----------

  // Translates every section not translated yet, in order (so a name is
  // translated as where it first comes), a few batches at a time, and keeps
  // each section's translations as they come: a stopped job resumes where it
  // stopped, and reading the book later costs nothing. Then saves the whole
  // translation as a text file (format 'txt') or a Markdown file ('md'). It
  // asks first, with the size, before using the AI key. Watchers are the
  // panel's engines for the book: { update(), known(k), translated(k, pairs) }.
  function createExport(url, book, settings, format) {
    const id = bookId(book.kind, url, settings);
    const watchers = new Set();
    const buttons = {
      counting: ['cancel'],
      confirm: ['go', 'cancel'],
      running: ['stop'],
      stopped: ['resume', 'partial', 'close'],
      error: ['resume', 'partial', 'close'],
      done: ['close'],
    };
    let phase = 'counting';
    let note = '';
    let parts = []; // per section: { blocks, same (already in the target language), tr: Map(original -> translation) }
    let total = 0; // characters in the book
    let left = 0; // characters not translated yet
    let todo = 0; // characters to translate when the run started
    let stopping = false;
    let stale = false; // the language or model changed
    let kept = false; // in bookIndex, so its saved parts go when it drops out
    let failed = '';
    let closed = false;
    let shown = 0;
    const dirty = new Set(); // sections with translations not saved yet
    let saveTimer = 0;

    const onStorage = (changes, area) => {
      if (area !== 'local' || !BOOK_KEYS.some((k) => k in changes)) return;
      stale = true;
      if (phase === 'running') stopping = true;
      else close();
    };
    chrome.storage.onChanged.addListener(onStorage);
    count();

    const job = {
      watch: (w) => watchers.add(w),
      unwatch: (w) => watchers.delete(w),
      view,
      act,
      // Still reading the book's text.
      busy: () => phase === 'counting' && !closed,
      get closed() {
        return closed;
      },
    };
    return job;

    function emit() {
      for (const w of watchers) w.update();
    }

    function known(k) {
      const tr = parts[k].tr;
      for (const w of watchers) for (const [text, t] of w.known(k) || []) if (!tr.has(text)) tr.set(text, t);
    }

    // Each section's text, what is translated already, and the size.
    async function count() {
      const n = book.sections.length;
      const blocks = [];
      for (let k = 0; k < n; k++) {
        if (closed) return;
        if (Date.now() - shown > 150) {
          shown = Date.now();
          note = `Reading the book's text... ${k + 1} of ${n} sections`;
          emit();
        }
        blocks.push(await book.blocks(k).catch(() => []));
      }
      const keys = blocks.flatMap((_, k) => [sectionKey(book.kind, url, k, settings), bookPartKey(id, k)]);
      const saved = await chrome.storage.local.get(keys);
      const list = [];
      for (let k = 0; k < n; k++) {
        const tr = new Map(Object.entries({ ...saved[bookPartKey(id, k)], ...saved[sectionKey(book.kind, url, k, settings)] }));
        list.push({ blocks: blocks[k], same: await sameLanguage(blocks[k]), tr });
      }
      if (closed) return;
      parts = list;
      parts.forEach((p, k) => {
        known(k);
        // Translated while reading: kept with the book too.
        if (p.tr.size > Object.keys(saved[bookPartKey(id, k)] || {}).length) dirty.add(k);
      });
      measure();
      if (!left) return finish();
      phase = 'confirm';
      note =
        `The book has ${number(total)} characters in ${n} sections, and ${number(left)} are not translated yet. ` +
        `Translating them uses your AI key (${settings.model}) and can take a while. Keep the side panel open; you can stop and resume later.`;
      emit();
    }

    // A section already in the target language goes into the file as it is.
    async function sameLanguage(blocks) {
      const sample = blocks.map((b) => b.text).join('\n').slice(0, 4000);
      if (sample.replace(/\s/g, '').length < 100) return false;
      const lang = await send('detect', { text: sample }).catch(() => '');
      return isTargetLanguage(lang, settings.targetLang);
    }

    function measure() {
      total = 0;
      left = 0;
      for (const p of parts) {
        const seen = new Set();
        for (const { text } of p.blocks) {
          total += text.length;
          if (p.same || p.tr.has(text) || seen.has(text)) continue;
          seen.add(text);
          left += text.length;
        }
      }
    }

    async function run() {
      const now = await getSettings();
      if (closed || phase === 'running') return;
      if (!now.apiKey) {
        phase = 'error';
        note = 'Add your AI key in the extension settings first.';
        return emit();
      }
      phase = 'running';
      stopping = false;
      failed = '';
      parts.forEach((_, k) => known(k));
      measure();
      todo = left;
      note = 'Translating the book...';
      emit();
      await keepBook().catch(() => {});
      const batches = plan();
      let next = 0;
      let active = 0;
      await new Promise((resolve) => {
        const launch = () => {
          while (active < MAX_BATCHES && next < batches.length && !stopping && !failed) {
            active++;
            translate(batches[next++]).finally(() => {
              active--;
              launch();
            });
          }
          if (!active) resolve();
        };
        launch();
      });
      await flush();
      if (closed) return;
      if (stale) {
        phase = 'error';
        note = 'The target language or AI model changed, so this stopped. Click ⤓ TXT or ⤓ MD to start again.';
        buttons.error = ['close'];
      } else if (failed) {
        phase = 'error';
        note = `Stopped at ${percent()}%: ${failed}`;
      } else if (stopping) {
        phase = 'stopped';
        note = `Stopped at ${percent()}%. The translations so far are kept: Resume goes on from here.`;
      } else return finish();
      emit();
    }

    // Batches of untranslated blocks in a row, as the open section makes them.
    function plan() {
      const out = [];
      parts.forEach((p, k) => {
        if (p.same) return;
        const units = p.blocks;
        const queued = new Set();
        let batch = null;
        for (let i = 0; i < units.length; i++) {
          const text = units[i].text;
          if (p.tr.has(text) || (queued.has(text) && !batch?.texts.includes(text))) {
            batch = null;
            continue;
          }
          if (batch && (batch.texts.length >= BATCH_COUNT || batch.chars + text.length > BATCH_CHARS)) batch = null;
          if (!batch) {
            batch = { k, from: i, last: i, texts: [], chars: 0 };
            out.push(batch);
          }
          if (!batch.texts.includes(text)) batch.texts.push(text);
          queued.add(text);
          batch.chars += text.length;
          batch.last = i;
        }
      });
      for (const b of out) {
        const units = parts[b.k].blocks;
        b.before = units.slice(Math.max(0, b.from - 3), b.from).map((u) => u.text);
        b.after = units.slice(b.last + 1, b.last + 3).map((u) => u.text);
      }
      return out;
    }

    async function translate(b) {
      const p = parts[b.k];
      // The open section may have translated some meanwhile.
      known(b.k);
      const texts = b.texts.filter((text) => !p.tr.has(text));
      if (!texts.length) return;
      try {
        const out = await send('translate', {
          texts,
          book: url,
          title: book.title,
          chapter: book.sections[b.k].title,
          before: b.before,
          after: b.after,
        });
        if (closed || stale) return;
        const pairs = texts.map((text, n) => [text, out[n]]);
        for (const [text, tr] of pairs) p.tr.set(text, tr);
        dirty.add(b.k);
        saveSoon();
        for (const w of watchers) w.translated(b.k, pairs);
        measure();
        if (!stopping) note = `Translating the book... ${percent()}% (at "${book.sections[b.k].title}")`;
        emit();
      } catch (err) {
        failed ||= err.message;
      }
    }

    function percent() {
      return todo ? Math.floor((100 * (todo - left)) / todo) : 100;
    }

    function saveSoon() {
      if (!saveTimer) saveTimer = setTimeout(flush, 3000);
    }

    async function flush() {
      clearTimeout(saveTimer);
      saveTimer = 0;
      if (!dirty.size || !kept) return;
      const items = {};
      for (const k of dirty) items[bookPartKey(id, k)] = Object.fromEntries(parts[k].tr);
      dirty.clear();
      await chrome.storage.local.set(items).catch((err) => {
        failed ||= `Could not save the translations: ${err.message}`;
      });
    }

    // The last MAX_BOOKS books keep their whole translation.
    async function keepBook() {
      const { bookIndex = [] } = await chrome.storage.local.get('bookIndex');
      const index = [{ id, n: parts.length }, ...bookIndex.filter((b) => b.id !== id)];
      const drop = index.splice(MAX_BOOKS);
      await chrome.storage.local.set({ bookIndex: index });
      kept = true;
      const keys = drop.flatMap((b) => Array.from({ length: b.n }, (_, k) => bookPartKey(b.id, k)));
      if (keys.length) await chrome.storage.local.remove(keys);
    }

    async function finish() {
      const name = save(false);
      phase = 'done';
      note = `Downloaded "${name}".`;
      emit();
      await keepBook().catch(() => {});
      await flush();
    }

    // A paragraph not translated yet (in a partial file) is in the original
    // language.
    function save(partial, as = format) {
      const md = as === 'md';
      const name = fileSafe(`${book.title} (${settings.targetLang}${partial ? ', unfinished' : ''})`) + (md ? '.md' : '.txt');
      // The byte order mark lets Windows and phone apps see a text file is
      // UTF-8 (rather than GBK); Markdown apps take UTF-8 anyway, and some
      // would not see a heading on the first line after one.
      const blob = md
        ? new Blob([markdown()], { type: 'text/markdown;charset=utf-8' })
        : new Blob([String.fromCharCode(0xfeff), plainText()], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      return name;
    }

    function translationOf(p, b) {
      return (p.same ? b.text : p.tr.get(b.text) ?? b.text).trim();
    }

    // The title, then each paragraph, with a blank line between paragraphs and
    // two between sections. Inline code loses its backticks.
    function plainText() {
      const text = [book.title];
      for (const p of parts) {
        const paras = p.blocks.map((b) => translationOf(p, b).replace(/`([^`]+)`/g, '$1').trim()).filter(Boolean);
        if (paras.length) text.push(paras.join('\n\n'));
      }
      return `${text.join('\n\n\n')}\n`;
    }

    // The title as "#", headings as "##" and below (the book's top heading
    // rank as "##"; a PDF's headings are all "##"), paragraphs as they are,
    // inline code as code, and other characters Markdown would take as
    // formatting escaped.
    function markdown() {
      const ranks = parts.flatMap((p) => p.blocks.filter((b) => b.heading && b.rank).map((b) => b.rank));
      const top = ranks.length ? Math.min(...ranks) : 1;
      const out = [`# ${mdLine(book.title)}`];
      for (const p of parts) {
        for (const b of p.blocks) {
          const text = translationOf(p, b);
          if (!text) continue;
          if (b.heading) out.push(`${'#'.repeat(Math.min(6, 2 + (b.rank || top) - top))} ${mdLine(text.replace(/\s*\n\s*/g, ' '))}`);
          else out.push(text.split('\n').map((line) => mdLine(line.trim())).join('\n'));
        }
      }
      return `${out.join('\n\n')}\n`;
    }

    function act(action, as) {
      if (closed) return;
      const stopped = phase === 'stopped' || phase === 'error';
      if ((action === 'go' && phase === 'confirm') || (action === 'resume' && stopped && !stale)) run();
      if (action === 'stop' && phase === 'running' && !stopping) {
        stopping = true;
        note = 'Stopping when the translations on their way are back...';
        emit();
      }
      if (action === 'again' && phase === 'done') {
        note = `Downloaded "${save(false, as === 'md' ? 'md' : 'txt')}".`;
        emit();
      }
      if (action === 'partial' && stopped && parts.length) {
        const name = save(true);
        note = `Downloaded "${name}". Paragraphs not translated yet are in the original language.`;
        emit();
      }
      if ((action === 'close' || action === 'cancel') && phase !== 'running') close();
    }

    function view() {
      const progress = phase === 'running' ? (todo ? (todo - left) / todo : 1) : -1;
      return { phase, text: note, progress, buttons: buttons[phase] };
    }

    function close() {
      closed = true;
      chrome.storage.onChanged.removeListener(onStorage);
      if (wholeBooks.get(url) === job) wholeBooks.delete(url);
      flush();
      emit();
    }
  }

  // ---------- opening a book ----------

  function loadDoc(url, data, label, tabId) {
    const known = docs.get(url);
    if (known && !data) {
      docs.delete(url);
      docs.set(url, known);
      return known;
    }
    const entry = { status: `Opening the ${label}...`, watchers: new Set() };
    const say = (text) => {
      entry.status = text;
      entry.watchers.forEach((fn) => fn(text));
    };
    entry.job = openBook(url, data, label, say, tabId);
    entry.job.catch(() => docs.get(url) === entry && docs.delete(url));
    docs.delete(url);
    docs.set(url, entry);
    while (docs.size > KEEP_DOCS) {
      // Not one whose text is being read for its text file.
      const oldest = [...docs.keys()].find((u) => !wholeBooks.get(u)?.busy());
      if (!oldest) break;
      docs.get(oldest).job.then((b) => b.destroy(), () => {});
      docs.delete(oldest);
    }
    return entry;
  }

  // Which kind of file it is comes from the file itself.
  async function openBook(url, data, label, say, tabId) {
    data ||= await download(url, label, say, tabId);
    const head = new TextDecoder('latin1').decode(data.subarray(0, 1024));
    if (head.includes('%PDF-')) return openPdf(url, data, say);
    if (head.startsWith('PK')) return openEpub(url, data, say);
    const page = /<html|<!doctype/i.test(head) ? ' The site sent a web page instead (a sign-in page, maybe).' : '';
    throw new Error(`This is not a PDF or EPUB file.${page}`);
  }

  async function openEpub(url, data, say) {
    say('Reading the EPUB...');
    const { title, sections } = await EpubBook.open(data, fileName(url));
    if (!sections.length) throw new Error('There is no text in this EPUB.');
    return { kind: 'epub', title, sections, blocks: async (k) => sections[k].blocks, destroy() {} };
  }

  async function openPdf(url, data, say) {
    say('Reading the PDF...');
    if (!pdfjs) {
      pdfjs = await import(chrome.runtime.getURL(`${LIB}pdf.min.mjs`));
      pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL(`${LIB}pdf.worker.min.mjs`);
    }
    const task = pdfjs.getDocument({
      data,
      cMapUrl: chrome.runtime.getURL(`${LIB}cmaps/`),
      cMapPacked: true,
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0,
    });
    let doc;
    try {
      doc = await task.promise;
    } catch (err) {
      if (err.name === 'PasswordException') throw new Error("This PDF is protected with a password, so it can't be read.");
      throw new Error(`This file could not be read as a PDF: ${err.message}`);
    }
    const sections = await PdfText.pdfSections(doc);
    const info = (await doc.getMetadata().catch(() => null))?.info;
    const title = (typeof info?.Title === 'string' && info.Title.trim()) || fileName(url);
    const lines = new Map(); // page -> its lines, shared by the sections on it
    const linesOf = (i) => {
      if (!lines.has(i)) lines.set(i, PdfText.pageLines(doc, i));
      return lines.get(i);
    };
    return {
      kind: 'pdf',
      title,
      sections,
      blocks: (k) => PdfText.sectionBlocks(doc, sections, k, linesOf),
      destroy: () => task.destroy(),
    };
  }

  // A file on the computer needs "Allow access to file URLs", or to be
  // chosen in the panel. A web address needs the site's permission, unless
  // the site lets any page fetch the file.
  async function download(url, label, say, tabId) {
    if (url.startsWith('file:')) {
      try {
        return await readFile(url);
      } catch {
        throw noAccess();
      }
    }
    let res;
    try {
      res = await fetch(url, { credentials: 'include' });
    } catch {
      const granted = await chrome.permissions.contains({ origins: [`${new URL(url).origin}/*`] });
      if (!granted) throw noAccess();
      throw new Error(`Could not download the ${label}. Check the connection and reload the tab.`);
    }
    // Some sites give the file only to their own pages: the page asks then.
    if ((res.status === 401 || res.status === 403) && tabId) {
      say(`Downloading the ${label} through the page...`);
      const data = await fetchInPage(tabId, url).catch(() => null);
      if (data) return data;
    }
    if (!res.ok) throw new Error(`Could not download the ${label} (error ${res.status}).`);
    if (!res.body) return new Uint8Array(await res.arrayBuffer());
    const total = Number(res.headers.get('content-length')) || 0;
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    let shown = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      if (Date.now() - shown > 200) {
        shown = Date.now();
        say(`Downloading the ${label}... ${mb(got)}${total ? ` of ${mb(total)}` : ''}`);
      }
    }
    const data = new Uint8Array(got);
    let at = 0;
    for (const c of chunks) {
      data.set(c, at);
      at += c.length;
    }
    return data;
  }

  // The tab's page fetches the file, as its own (with its address as the
  // referrer, and its cookies), and hands it over as base64.
  async function fetchInPage(tabId, url) {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      func: async (address) => {
        const res = await fetch(address, { credentials: 'include' });
        if (!res.ok) return null;
        const bytes = new Uint8Array(await res.arrayBuffer());
        let text = '';
        for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(text);
      },
      args: [url],
    });
    if (!result) return null;
    const text = atob(result);
    const data = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) data[i] = text.charCodeAt(i);
    return data;
  }

  function noAccess() {
    const err = new Error('No access');
    err.name = 'NoAccess';
    return err;
  }

  // fetch() can't read file: addresses; XMLHttpRequest can, with access.
  function readFile(address) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', address);
      xhr.responseType = 'arraybuffer';
      xhr.onload = () => (xhr.response?.byteLength ? resolve(new Uint8Array(xhr.response)) : reject(new Error('Empty')));
      xhr.onerror = () => reject(new Error('Blocked'));
      xhr.send();
    });
  }

  // ---------- helpers ----------

  function fileName(url) {
    try {
      const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
      return name.replace(/\.(pdf|epub)$/i, '') || 'Book';
    } catch {
      return 'Book';
    }
  }

  function mb(bytes) {
    return `${(bytes / 1048576).toFixed(1)} MB`;
  }

  function number(n) {
    return n.toLocaleString('en-US');
  }

  // One line of Markdown that shows as the text it is: code spans kept, and
  // characters that would make emphasis, links, HTML or a heading, list or
  // quote at the start of the line escaped.
  function mdLine(text) {
    const escaped = text
      .split(/(`[^`]+`)/)
      .map((part, i) => (i % 2 ? part : part.replace(/[\\*_[\]<>~]/g, (c) => `\\${c}`)))
      .join('');
    return escaped.replace(/^(\s*)([#+=|-]|\d+(?=[.)]))/, (m, space, mark) => (/\d/.test(mark) ? `${space}${mark}\\` : `${space}\\${mark}`));
  }

  // Characters Windows doesn't allow in file names.
  function fileSafe(name) {
    return name.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150) || 'Book';
  }

  async function send(type, payload) {
    const res = await chrome.runtime.sendMessage({ type, ...payload });
    if (!res?.ok) throw new Error(res?.error || 'Extension error');
    return res.result;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  return { urlOf, open };
})();
