// The text of an EPUB as AI Book Reader reads it. An EPUB is a zip file of
// XHTML pages: the package file (OPF) lists them in reading order (the
// spine), and a table of contents (an EPUB 3 nav page or an EPUB 2 NCX file)
// points to where each chapter starts, a page and maybe a place in it. The
// pages' text is taken as blocks (headings, paragraphs, list items, table
// cells), and the contents entries, two levels deep, cut the book into
// sections. Loaded by the side panel (sidepanel-book.js).

const EpubBook = (() => {
  const TOC_DEPTH = 2; // contents levels that become sections
  const LARGE = 100000; // characters: a section this long is cut at its headings
  // Elements that start a new block. The text of anything else runs on.
  const BLOCK = new Set(
    (
      'address article aside blockquote body caption center dd details dialog div dl dt fieldset figcaption figure footer ' +
      'form h1 h2 h3 h4 h5 h6 header hgroup hr li main nav ol p section summary table tbody td tfoot th thead tr ul'
    ).split(' '),
  );
  // Left out: code listings, pictures, formulas, and ruby readings (furigana).
  const SKIP = new Set('audio canvas embed head iframe img math noscript object pre rp rt script style svg template title video'.split(' '));
  const CJK = /[\u3000-\u303f\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;
  const INVISIBLE = new RegExp(`[${String.fromCharCode(0xad, 0x200b, 0x200c, 0x200d, 0xfeff)}]`, 'g');
  // Books made from plain text start each paragraph on a new line indented
  // with ideographic spaces, all inside one <p>.
  const PARAGRAPH = new RegExp(`\\n[ \\t]*(?=${String.fromCharCode(0x3000)})`);
  // Chapter titles that books from plain text don't mark as headings: a short
  // paragraph, or for Chinese, also a short line inside one.
  const CJK_CHAPTER = /^第[〇零一二三四五六七八九十百千两0-9０-９]+[回章節节卷部篇集](?![\u3400-\u9fff])/;
  const CHAPTER = new RegExp(`${CJK_CHAPTER.source}|^(chapter|book|part)\\s+([0-9]+|[ivxlc]+)\\b`, 'i');
  const QUOTES = '[' + String.fromCharCode(0x2010) + '-' + String.fromCharCode(0x206f) + ']';

  // { title, sections: [{ title, level, blocks: [{ text, heading }] }] }
  async function open(data, fallbackTitle) {
    const zip = unzip(data);
    const container = await zip.xml('META-INF/container.xml');
    const opfPath = container && byTag(container, 'rootfile')[0]?.getAttribute('full-path');
    if (!opfPath) throw new Error('This file is not an EPUB book (it has no package file).');
    if (await drm(zip)) throw new Error('This EPUB is copy-protected (DRM), so its text can\'t be read.');
    const opf = await zip.xml(opfPath);
    if (!opf) throw new Error('The EPUB\'s package file could not be read.');

    const items = new Map(); // id -> { path, type, props }
    for (const item of byTag(opf, 'item')) {
      items.set(item.getAttribute('id'), {
        path: resolve(opfPath, item.getAttribute('href') || '').path,
        type: item.getAttribute('media-type') || '',
        props: item.getAttribute('properties') || '',
      });
    }
    const spineEl = byTag(opf, 'spine')[0];
    const spine = byTag(opf, 'itemref')
      .filter((ref) => ref.getAttribute('linear') !== 'no')
      .map((ref) => items.get(ref.getAttribute('idref')))
      .filter((item) => item && (/html/i.test(item.type) || /\.x?html?$/i.test(item.path)));

    const pages = [];
    for (const item of spine) {
      const doc = await zip.html(item.path);
      if (!doc) continue;
      const body = byTag(doc, 'body')[0] || doc.documentElement;
      pages.push({ path: item.path, ...blocksOf(body) });
    }
    const toc = (await navToc(zip, items)) || (await ncxToc(zip, items, spineEl)) || [];
    const title = tidy(byTag(opf, 'title')[0]?.textContent || '') || fallbackTitle;
    return { title, sections: cut(toc, pages) };
  }

  // ---------- sections ----------

  // Each contents entry starts a section that runs to the next one. Pages
  // before the first entry are "Beginning". A book without usable contents
  // gets a section per page.
  function cut(toc, pages) {
    const offset = [];
    let total = 0;
    for (const p of pages) {
      offset.push(total);
      total += p.blocks.length;
    }
    const all = pages.flatMap((p) => p.blocks);
    const byPath = new Map(pages.map((p, i) => [p.path, i]));
    const byLower = new Map(pages.map((p, i) => [p.path.toLowerCase(), i]));
    let marks = [];
    for (const entry of toc) {
      if (entry.level >= TOC_DEPTH) continue;
      const i = byPath.get(entry.path) ?? byLower.get(entry.path.toLowerCase());
      if (i === undefined) continue;
      const within = entry.id && pages[i].anchors.has(entry.id) ? pages[i].anchors.get(entry.id) : 0;
      marks.push({ title: entry.title, level: entry.level, at: offset[i] + within });
    }
    if (!marks.length) {
      marks = pages.map((p, i) => ({ title: p.blocks.find((b) => b.heading)?.text.slice(0, 80) || `Part ${i + 1}`, level: 0, at: offset[i] }));
    }
    // In reading order; for entries at the same place (a part and its first
    // chapter), the later one.
    marks = marks.map((m, n) => ({ ...m, n })).sort((a, b) => a.at - b.at || a.n - b.n);
    const kept = [];
    for (const m of marks) {
      if (m.at >= total) continue;
      if (kept.length && kept[kept.length - 1].at === m.at) kept.pop();
      kept.push(m);
    }
    if (!kept.length) return all.length ? [{ title: 'Beginning', level: 0, blocks: all }] : [];
    if (kept[0].at > 0) kept.unshift({ title: 'Beginning', level: 0, at: 0 });
    const top = Math.min(...kept.map((m) => m.level));
    return kept.flatMap((m, k) => atHeadings({ title: m.title, level: m.level - top, blocks: all.slice(m.at, k + 1 < kept.length ? kept[k + 1].at : total) }));
  }

  // A section over LARGE characters (the contents don't go into it, say) is
  // cut before each heading of the highest rank found at least twice in it.
  function atHeadings(section) {
    if (section.blocks.reduce((n, b) => n + b.text.length, 0) <= LARGE) return [section];
    const ranks = section.blocks.filter((b) => b.rank).map((b) => b.rank);
    const rank = [...new Set(ranks)].sort((a, b) => a - b).find((r) => ranks.filter((x) => x === r).length >= 2);
    if (!rank) return [section];
    const parts = [];
    section.blocks.forEach((b, i) => {
      if (b.rank === rank || !parts.length) parts.push({ title: b.rank === rank ? titleAt(section.blocks, i) : section.title, level: section.level, blocks: [] });
      parts[parts.length - 1].blocks.push(b);
    });
    return parts;
  }

  // A heading, with the next line when the heading is only a number (第三回,
  // then the chapter's name).
  function titleAt(blocks, i) {
    const next = blocks[i + 1];
    const title = blocks[i].text.length <= 8 && next && !next.rank && next.text.length <= 40 ? `${blocks[i].text} ${next.text}` : blocks[i].text;
    return title.slice(0, 80);
  }

  // EPUB 3: the nav page's table of contents, as nested lists of links.
  async function navToc(zip, items) {
    const nav = [...items.values()].find((item) => /(^|\s)nav(\s|$)/.test(item.props));
    const doc = nav && (await zip.html(nav.path));
    if (!doc) return null;
    const navs = byTag(doc, 'nav');
    const toc = navs.find((n) => /\btoc\b/.test(n.getAttribute('epub:type') || n.getAttribute('role') || '')) || navs[0];
    const list = toc && kids(toc, 'ol')[0];
    if (!list) return null;
    const out = [];
    const walk = (ol, level) => {
      for (const li of kids(ol, 'li')) {
        const link = kids(li, 'a')[0];
        const title = tidy(link?.textContent || kids(li, 'span')[0]?.textContent || '');
        const href = link?.getAttribute('href');
        if (title && href) out.push({ title, level, ...resolve(nav.path, href) });
        const sub = kids(li, 'ol')[0];
        if (sub) walk(sub, level + 1);
      }
    };
    walk(list, 0);
    return out.length ? out : null;
  }

  // EPUB 2: the NCX file's nested navPoints.
  async function ncxToc(zip, items, spineEl) {
    const ncx = items.get(spineEl?.getAttribute('toc')) || [...items.values()].find((item) => item.type === 'application/x-dtbncx+xml');
    const doc = ncx && (await zip.xml(ncx.path));
    const map = doc && byTag(doc, 'navMap')[0];
    if (!map) return null;
    const out = [];
    const walk = (parent, level) => {
      for (const point of kids(parent, 'navPoint')) {
        const title = tidy(byTag(kids(point, 'navLabel')[0] || point, 'text')[0]?.textContent || '');
        const src = kids(point, 'content')[0]?.getAttribute('src');
        if (title && src) out.push({ title, level, ...resolve(ncx.path, src) });
        walk(point, level + 1);
      }
    };
    walk(map, 0);
    return out.length ? out : null;
  }

  // ---------- text ----------

  // The blocks of a page, { text, heading, rank } (rank: 1 to 6 for h1 to h6,
  // 2 for a chapter title in a paragraph, 0 for text), and where each id on
  // it starts (a block index).
  function blocksOf(root) {
    const blocks = [];
    const anchors = new Map();
    const mark = (el) => {
      for (const node of [el, ...el.getElementsByTagName('*')]) {
        const id = node.getAttribute('id');
        if (id && !anchors.has(id)) anchors.set(id, blocks.length);
      }
    };
    const walk = (el, rank) => {
      let run = '';
      const flush = () => {
        const pieces = []; // [text, rank]
        for (const para of run.split(PARAGRAPH)) {
          let lines = [];
          for (const line of para.split('\n')) {
            const t = tidy(line);
            if (rank || t.length > 40 || !CJK_CHAPTER.test(t)) {
              lines.push(line);
              continue;
            }
            pieces.push([lines.join('\n'), 0], [line, 2]);
            lines = [];
          }
          pieces.push([lines.join('\n'), 0]);
        }
        for (const [piece, lineRank] of pieces) {
          // A separator line run into the text after it.
          const text = tidy(piece).replace(/^[-\u2014\u2013_=~*·.．]{6,}\s*/, '');
          // Nothing to read: a line of dashes, say.
          if (!/[\p{L}\p{N}]/u.test(text)) continue;
          const r = rank || lineRank || (text.length <= 80 && CHAPTER.test(text) ? 2 : 0);
          for (const part of r ? [text] : PdfText.splitLong(text)) blocks.push({ text: part, heading: r > 0, rank: r });
        }
        run = '';
      };
      for (const node of el.childNodes) {
        if (node.nodeType === 3) {
          run += node.data;
          continue;
        }
        if (node.nodeType !== 1) continue;
        const name = node.localName.toLowerCase();
        if (name === 'img') run += dropCap(node);
        if (SKIP.has(name) || dropped(node)) {
          mark(node);
          continue;
        }
        if (name === 'br') {
          run += '\n';
          continue;
        }
        if (BLOCK.has(name) || hasBlock(node)) {
          flush();
          mark(node);
          walk(node, rank || (/^h[1-6]$/.test(name) ? Number(name[1]) : 0));
          continue;
        }
        mark(node);
        run += inline(node);
      }
      flush();
    };
    walk(root, 0);
    return { blocks, anchors };
  }

  // Text inside a block. Inline code goes in backticks, as on web pages.
  function inline(el) {
    let text = '';
    for (const node of el.childNodes) {
      if (node.nodeType === 3) text += node.data;
      if (node.nodeType !== 1) continue;
      const name = node.localName.toLowerCase();
      if (name === 'img') text += dropCap(node);
      if (SKIP.has(name) || dropped(node)) continue;
      if (name === 'br') text += '\n';
      else if (/^(code|kbd|samp|tt)$/.test(name) && node.textContent.trim()) text += `\`${node.textContent.trim()}\``;
      else text += inline(node);
    }
    return text;
  }

  // A big first letter drawn as a picture: its alt text is the letter (or
  // like "block-F"), and the rest of the word follows it.
  function dropCap(img) {
    const letter = (img.getAttribute('alt') || '').trim().match(/^(?:.*[-_ ])?([A-Za-z])$/)?.[1];
    if (!letter) return '';
    let next = img.nextSibling;
    while (next && next.nodeType === 3 && !next.data.trim()) next = next.nextSibling;
    if (!next || next.nodeType !== 3) return '';
    const after = next.data.trimStart();
    if (!/^[A-Za-z]/.test(after)) return '';
    next.data = after;
    return letter;
  }

  function hasBlock(el) {
    for (const node of el.getElementsByTagName('*')) if (BLOCK.has(node.localName.toLowerCase())) return true;
    return false;
  }

  // Page numbers and footnote marks (a number linking to its note), which
  // would be read out in the middle of a sentence.
  function dropped(el) {
    const type = `${el.getAttribute('epub:type') || ''} ${el.getAttribute('role') || ''}`;
    if (/\b(pagebreak|noteref|doc-pagebreak|doc-noteref)\b/.test(type)) return true;
    if (/\bpagenum\b/i.test(el.getAttribute('class') || '')) return true;
    const name = el.localName.toLowerCase();
    const text = el.textContent.trim();
    // A bracketed number on its own, even without a link: [12].
    if (/^\[\d{1,3}\]$/.test(text)) return true;
    const mark = /^[[(]?[\d*†‡§¶]{1,4}[\])]?$/.test(text);
    if (name === 'a' && mark && (el.getAttribute('href') || '').includes('#')) return true;
    if (name === 'sup' && mark && [...el.getElementsByTagName('*')].some((n) => n.localName === 'a' && (n.getAttribute('href') || '').includes('#'))) return true;
    return false;
  }

  // Spaces collapsed. A line break next to Chinese or Japanese text joins
  // the lines without a space.
  function tidy(text) {
    const cjk = CJK.source;
    const near = `(?:${cjk}|${QUOTES})`;
    const lineBreak = '[ \\t\\r]*\\n[ \\t\\r\\n]*';
    return text
      .replace(INVISIBLE, '')
      .replace(new RegExp(`(${cjk})${lineBreak}(?=${near})`, 'g'), '$1')
      .replace(new RegExp(`(${near})${lineBreak}(?=${cjk})`, 'g'), '$1')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // ---------- the zip file ----------

  // Reads the zip's central directory; files are inflated when asked for.
  function unzip(data) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let end = -1;
    for (let i = data.length - 22; i >= Math.max(0, data.length - 65557); i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        end = i;
        break;
      }
    }
    if (end < 0) throw new Error('This file is not an EPUB book (it is not a zip file).');
    const entries = new Map();
    let at = view.getUint32(end + 16, true);
    const count = view.getUint16(end + 10, true);
    const utf8 = new TextDecoder();
    for (let n = 0; n < count && view.getUint32(at, true) === 0x02014b50; n++) {
      const nameLength = view.getUint16(at + 28, true);
      const name = utf8.decode(data.subarray(at + 46, at + 46 + nameLength));
      entries.set(name, {
        method: view.getUint16(at + 10, true),
        size: view.getUint32(at + 20, true),
        local: view.getUint32(at + 42, true),
      });
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    const lower = new Map([...entries.keys()].map((name) => [name.toLowerCase(), name]));

    async function bytes(path) {
      const entry = entries.get(path) || entries.get(lower.get(path.toLowerCase()));
      if (!entry) return null;
      const start = entry.local + 30 + view.getUint16(entry.local + 26, true) + view.getUint16(entry.local + 28, true);
      const raw = data.subarray(start, start + entry.size);
      if (entry.method === 0) return raw;
      if (entry.method !== 8) throw new Error('This EPUB uses a kind of compression that can\'t be read.');
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }

    return {
      has: (path) => entries.has(path) || lower.has(path.toLowerCase()),
      async xml(path) {
        const b = await bytes(path);
        return b && parse(decode(b), 'application/xml');
      },
      // XHTML, or HTML for pages that aren't well-formed XML.
      async html(path) {
        const b = await bytes(path);
        if (!b) return null;
        const text = decode(b);
        return parse(text, 'application/xhtml+xml') || parse(text, 'text/html');
      },
    };
  }

  // Copy protection encrypts the pages themselves (an EPUB may encrypt only
  // its fonts, which doesn't matter here).
  async function drm(zip) {
    if (!zip.has('META-INF/encryption.xml')) return false;
    const doc = await zip.xml('META-INF/encryption.xml');
    return !!doc && byTag(doc, 'CipherReference').some((ref) => /\.x?html?$/i.test(ref.getAttribute('URI') || ''));
  }

  function decode(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
    const label = head.match(/encoding=["']([\w.:-]+)["']/i)?.[1] || head.match(/charset=["']?([\w.:-]+)/i)?.[1] || 'utf-8';
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {
      return new TextDecoder().decode(bytes);
    }
  }

  function parse(text, type) {
    const doc = new DOMParser().parseFromString(text, type);
    return doc.getElementsByTagName('parsererror').length ? null : doc;
  }

  // ---------- helpers ----------

  // Elements by local name, whatever their namespace.
  function byTag(node, name) {
    return [...node.getElementsByTagNameNS('*', name)];
  }

  function kids(el, name) {
    return [...el.children].filter((c) => c.localName === name);
  }

  // A link's target, from the file it is in: { path, id } inside the zip.
  function resolve(from, href) {
    try {
      const url = new URL(href, `https://book.invalid/${from.split('/').map(encodeURIComponent).join('/')}`);
      return { path: decodeURIComponent(url.pathname.slice(1)), id: decodeURIComponent(url.hash.slice(1)) };
    } catch {
      return { path: href, id: '' };
    }
  }

  return { open };
})();
