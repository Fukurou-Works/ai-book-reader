// The text of a PDF as AI Book Reader reads it: paragraphs and headings in
// reading order, in sections taken from the PDF's outline (its bookmarks).
// PDF.js gives the text as runs placed on the page; these are put back into
// lines, and the lines into paragraphs, from how the page is laid out.
// Loaded by the side panel (sidepanel-book.js), and by the tests under Node.
// splitLong is used for EPUBs too.

const PdfText = (() => {
  const OUTLINE_DEPTH = 2; // outline levels that become sections
  const PAGES_PER_SECTION = 10; // for a PDF without an outline
  const MAX_BLOCK_CHARS = 1500; // longer paragraphs are split between sentences
  const FURNITURE_SAMPLE = 8; // pages looked at around a short section for running heads

  // [{ title, level, page, y }] in reading order. page counts from 0; y is
  // where the section starts on its page, in PDF units from the bottom, or null
  // for the top of the page. Each section runs to the start of the next.
  async function pdfSections(doc) {
    const found = [];
    const walk = async (items, level) => {
      for (const item of items || []) {
        const at = await outlineTarget(doc, item.dest);
        const title = (item.title || '').replace(/\s+/g, ' ').trim();
        if (at && title) found.push({ title, level, ...at });
        if (level + 1 < OUTLINE_DEPTH) await walk(item.items, level + 1);
      }
    };
    await walk(await doc.getOutline().catch(() => null), 0);
    found.sort((a, b) => a.page - b.page || startY(b) - startY(a));
    // Entries for the same place (a part and its first chapter): the inner one.
    const sections = [];
    for (const s of found) {
      const last = sections[sections.length - 1];
      if (last && last.page === s.page && startY(last) === startY(s)) sections[sections.length - 1] = s;
      else sections.push(s);
    }
    if (!sections.length) return pageSections(doc.numPages);
    if (sections[0].page > 0 || sections[0].y != null) sections.unshift({ title: 'Beginning', level: 0, page: 0, y: null });
    return sections;
  }

  function startY(s) {
    return s.y ?? Infinity;
  }

  function pageSections(count) {
    const size = count <= PAGES_PER_SECTION * 1.5 ? count : PAGES_PER_SECTION;
    const sections = [];
    for (let page = 0; page < count; page += size) {
      const last = Math.min(count, page + size);
      sections.push({ title: last - page > 1 ? `Pages ${page + 1}-${last}` : `Page ${page + 1}`, level: 0, page, y: null });
    }
    return sections;
  }

  // Where an outline entry points: { page, y }, or null.
  async function outlineTarget(doc, dest) {
    try {
      if (typeof dest === 'string') dest = await doc.getDestination(dest);
      if (!Array.isArray(dest) || !dest.length) return null;
      const page = dest[0] && typeof dest[0] === 'object' ? await doc.getPageIndex(dest[0]) : Number(dest[0]);
      if (!Number.isInteger(page) || page < 0 || page >= doc.numPages) return null;
      const kind = dest[1]?.name;
      const y = kind === 'XYZ' ? dest[3] : kind === 'FitH' || kind === 'FitBH' ? dest[2] : null;
      return { page, y: typeof y === 'number' ? y : null };
    } catch {
      return null;
    }
  }

  // ---------- lines ----------

  // The lines of text on page i (from 0): [{ text, x, y, right, size }], in the
  // order the PDF has them, which is nearly always reading order. x and right
  // are where the line starts and ends, y its baseline, size its font size.
  async function pageLines(doc, i) {
    const page = await doc.getPage(i + 1);
    const { items } = await page.getTextContent();
    page.cleanup();
    const lines = [];
    let line = null;
    for (const item of items) {
      if (typeof item.str !== 'string' || !item.str) continue;
      const [a, b, c, d, x, y] = item.transform;
      // Turned text, like a stamp up the margin, is not part of the reading.
      if (Math.abs(b) > Math.abs(a) * 0.1 || Math.abs(c) > Math.abs(d) * 0.1) continue;
      const size = Math.abs(d) || Math.abs(a);
      const run = { str: item.str, x, y, right: x + (item.width || 0), size };
      const near = line && Math.abs(y - line.y) < Math.max(size, line.size) * 0.5 && x > line.right - Math.max(size, line.size);
      if (near) {
        line.runs.push(run);
        line.right = Math.max(line.right, run.right);
        // The baseline and size are those of the line's main text, not of a
        // footnote mark.
        if (/\S/.test(run.str) && size > line.size) Object.assign(line, { y, size });
      } else {
        line = { runs: [run], x, y, right: run.right, size: /\S/.test(run.str) ? size : 0 };
        lines.push(line);
      }
    }
    return joinDropCaps(lines.map(finishLine).filter((l) => l.text));
  }

  // A drop cap is a paragraph's first letter, set large beside its first
  // lines. PDFs often keep it apart from them, even ahead of the chapter's
  // heading. It goes with the line beside its top, as the line's cap (put
  // back at its start by withCap), and the lines beside it count as starting
  // where it does: they are only moved right to make room for it, and are not
  // an indented passage.
  const DROP_CAP = /^["“‘'(]?\p{L}[’']?$/u;
  function joinDropCaps(lines) {
    const caps = lines.filter((l) => DROP_CAP.test(l.text));
    const joined = new Set();
    for (const cap of caps) {
      const beside = lines.filter(
        (l) => !caps.includes(l) && l.size * 1.3 <= cap.size && l.x >= cap.right - l.size * 0.5 && l.x <= cap.right + l.size * 2,
      );
      let first = null;
      for (const l of beside) {
        if (l.y >= cap.y - l.size * 0.5 && l.y <= cap.y + cap.size && (!first || l.y > first.y)) first = l;
      }
      if (!first) continue;
      for (const l of beside) {
        if (Math.abs(l.x - first.x) < 1 && l.y < first.y && l.y > cap.y - cap.size) l.x = cap.x;
      }
      first.cap = cap.text;
      first.x = cap.x;
      joined.add(cap);
    }
    return joined.size ? lines.filter((l) => !joined.has(l)) : lines;
  }

  // Joins a line's runs, without footnote marks: small raised numbers or
  // symbols.
  function finishLine(line) {
    let text = '';
    let prev = null;
    for (const run of line.runs) {
      const mark = run.size < line.size * 0.85 && run.y - line.y > line.size * 0.15 && /^[\s\d*†‡§¶,.–-]+$/.test(run.str);
      if (mark) continue;
      if (prev && text && run.x - prev.right > run.size * 0.15 && !/\s$/.test(text) && !/^\s/.test(run.str)) text += ' ';
      text += run.str;
      prev = run;
    }
    const start = line.runs.find((r) => /\S/.test(r.str));
    // spaced: the PDF has a space before the line's first word, which tells
    // whether a drop cap is a word of its own ("A long time") or not ("When").
    return {
      text: text.replace(/\s+/g, ' ').trim(),
      x: start ? start.x : line.x,
      y: line.y,
      right: line.right,
      size: line.size,
      spaced: /^\s/.test(text),
    };
  }

  // ---------- paragraphs ----------

  // The blocks of section k: [{ text, heading }]. linesOf(i) gives page i's
  // lines (cached by the caller).
  async function sectionBlocks(doc, sections, k, linesOf) {
    const start = sections[k];
    const end = sections[k + 1] || { page: doc.numPages, y: null };
    const last = Math.min(doc.numPages - 1, end.y == null ? end.page - 1 : end.page);
    const pages = [];
    for (let i = start.page; i <= last; i++) pages.push({ index: i, lines: await linesOf(i) });
    // Running heads and page numbers show on many pages: a short section is
    // looked at together with the pages around it.
    const sample = [...pages];
    for (let i = 1; sample.length < FURNITURE_SAMPLE && (start.page - i >= 0 || last + i < doc.numPages); i++) {
      if (start.page - i >= 0) sample.push({ index: start.page - i, lines: await linesOf(start.page - i) });
      if (last + i < doc.numPages) sample.push({ index: last + i, lines: await linesOf(last + i) });
    }
    const furniture = runningLines(sample);
    const body = bodySize(sample);
    const words = wordCounts(sample);
    const lines = [];
    for (const { index, lines: all } of pages) {
      const kept = stripFurniture(all, furniture, body);
      const stats = pageStats(kept, body);
      for (const line of kept) {
        const after = index > start.page || line.y <= startY(start) + 1;
        const before = index < end.page || line.y > startY(end) + 1;
        if (after && before) lines.push({ ...line, text: withCap(line, words), page: index, stats });
      }
    }
    return toBlocks(lines, body);
  }

  const WORD = /\p{L}+(?:[’']\p{L}+)*/gu;

  // How often each word (in lower case) is in the pages' text. A letter
  // followed by a full stop is an initial, not a word; the first word of a
  // line with a drop cap may be only part of one.
  function wordCounts(pages) {
    const counts = new Map();
    for (const { lines } of pages) {
      for (const l of lines) {
        let first = true;
        for (const m of l.text.matchAll(WORD)) {
          const skip = (first && l.cap) || (m[0].length === 1 && l.text[m.index + 1] === '.');
          first = false;
          if (!skip) counts.set(m[0].toLowerCase(), (counts.get(m[0].toLowerCase()) || 0) + 1);
        }
      }
    }
    return counts;
  }

  // A drop cap's line with the cap back at its start. The PDF seldom tells
  // whether the cap is a word of its own ("I grew") or the start of one
  // ("In", "When"), so the text around it does: the cap stands apart when
  // its letter is a word there, and the line's first word is found there
  // more often than the two joined.
  function withCap(line, counts) {
    if (!line.cap) return line.text;
    const n = (w) => counts.get(w) || 0;
    const letter = /^["“‘'(]?(\p{L})$/u.exec(line.cap)?.[1].toLowerCase();
    const next = (line.text.match(WORD)?.[0] || '').toLowerCase();
    const apart = line.spaced || (letter && n(letter) > 1 && n(next) >= n(letter + next));
    return line.cap + (apart ? ' ' : '') + line.text;
  }

  // The font size most of the text is in.
  function bodySize(pages) {
    const weight = new Map();
    for (const { lines } of pages) {
      for (const l of lines) {
        const size = Math.round(l.size * 2) / 2;
        weight.set(size, (weight.get(size) || 0) + l.text.length);
      }
    }
    let best = 0;
    let bestWeight = -1;
    for (const [size, w] of weight) if (w > bestWeight) [best, bestWeight] = [size, w];
    return best || 10;
  }

  // Texts (digits ignored) that top or end several pages: running heads, page
  // numbers.
  function runningLines(pages) {
    const counts = new Map();
    for (const { lines } of pages) {
      const seen = new Set();
      for (const l of [...lines.slice(0, 2), ...lines.slice(-2)]) seen.add(shape(l.text));
      for (const s of seen) counts.set(s, (counts.get(s) || 0) + 1);
    }
    const min = Math.max(3, Math.ceil(pages.length * 0.3));
    return new Set([...counts].filter(([, n]) => n >= min).map(([s]) => s));
  }

  function shape(text) {
    return text.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ');
  }

  const PAGE_NUMBER = /^(page\s*)?(\d{1,4}|[ivxlc]{1,7})(\s*(of|\/)\s*\d{1,4})?$/i;

  // Takes the running heads and page numbers off the top and bottom of a page,
  // and footnotes (smaller text below the last line of body text) off the
  // bottom.
  function stripFurniture(lines, furniture, body) {
    let from = 0;
    let to = lines.length;
    const isFurniture = (l) => furniture.has(shape(l.text)) || PAGE_NUMBER.test(l.text);
    while (from < to && from < 2 && isFurniture(lines[from])) from++;
    while (to > from && lines.length - to < 2 && isFurniture(lines[to - 1])) to--;
    let lastBody = to - 1;
    while (lastBody >= from && lines[lastBody].size < body * 0.9) lastBody--;
    const footnotes = lastBody >= from && to - 1 - lastBody > 0 && lines.slice(lastBody + 1, to).every((l) => l.y < lines[lastBody].y);
    return lines.slice(from, footnotes ? lastBody + 1 : to);
  }

  // The page's lines of body text (their left and right ends tell its
  // columns and indents) and the usual distance between them.
  function pageStats(lines, body) {
    const main = lines.filter((l) => Math.abs(l.size - body) < body * 0.1);
    const use = main.length >= 3 ? main : lines;
    const gaps = [];
    for (let i = 1; i < use.length; i++) {
      const gap = use[i - 1].y - use[i].y;
      if (gap > 0 && gap < body * 3) gaps.push(gap);
    }
    return { lines: use, lineGap: mode(gaps) ?? body * 1.2 };
  }

  // Whether the line starts right of where other lines of its column start: a
  // paragraph's first line.
  function indented(line, stats, body) {
    const from = line.x - body * 3;
    const to = line.x - body * 0.6;
    return stats.lines.filter((l) => l.x >= from && l.x <= to).length >= 2;
  }

  // Whether the line ends well before the other lines of its column do.
  function endsShort(line, stats, body) {
    const rights = stats.lines.filter((l) => Math.abs(l.x - line.x) <= body * 3).map((l) => l.right).sort((a, b) => a - b);
    return rights.length > 2 && line.right < rights[Math.floor(rights.length * 0.9)] - body * 4;
  }

  // The most common value, to the nearest whole unit.
  function mode(values) {
    const counts = new Map();
    for (const v of values) counts.set(Math.round(v), (counts.get(Math.round(v)) || 0) + 1);
    let best = null;
    let bestCount = 0;
    for (const [v, n] of counts) if (n > bestCount || (n === bestCount && v < best)) [best, bestCount] = [v, n];
    return best;
  }

  const SENTENCE_END = /[.!?:;。！？：”"’)\]]$/;

  // A new paragraph starts at a heading, after a blank line, at an indented
  // line, and where an indented passage ends with a sentence (two indented
  // lines may also be a paragraph of one line and the next paragraph's first
  // line, which goes on below). Across a page or column break only an indent,
  // or a short line ending a sentence before it, tells. A paragraph of one
  // line ends short, and the next paragraph's first line is indented as much
  // as it is.
  function toBlocks(lines, body) {
    const blocks = [];
    let cur = null;
    let prev = null;
    for (const line of lines) {
      const heading = line.size > body * 1.2 && line.text.length < 200;
      let fresh = !cur || heading !== cur.heading || (heading && Math.abs(line.size - cur.size) > body * 0.1);
      if (!fresh) {
        const indent = body * 0.6;
        if (line.page !== prev.page || line.y > prev.y + line.size) {
          fresh = indented(line, line.stats, body) || (endsShort(prev, prev.stats, body) && SENTENCE_END.test(prev.text));
        } else {
          fresh =
            prev.y - line.y > Math.max(line.stats.lineGap, line.size) * 1.4 ||
            (line.x > prev.x + indent && indented(line, line.stats, body)) ||
            (cur.lines > 1 && line.x < prev.x - indent && SENTENCE_END.test(prev.text)) ||
            (Math.abs(line.x - prev.x) <= indent &&
              indented(line, line.stats, body) &&
              endsShort(prev, prev.stats, body) &&
              SENTENCE_END.test(prev.text));
        }
      }
      if (fresh) {
        cur = { text: line.text, heading, size: line.size, lines: 1 };
        blocks.push(cur);
      } else {
        cur.text = joinLines(cur.text, line.text);
        cur.lines++;
      }
      prev = line;
    }
    // Small bits of text are labels in figures and tables, not reading.
    const label = (b) => b.size < body * 0.9 && b.text.length < 40 && !/[.!?。！？]$/.test(b.text);
    return blocks
      .filter((b) => /\p{L}/u.test(b.text) && !label(b))
      .flatMap((b) => splitLong(b.text).map((text) => ({ text, heading: b.heading })));
  }

  const CJK = /[\u3000-\u303f\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;

  // A word broken at the end of a line keeps its hyphen ("well-known" must, and
  // "con-tinued" still reads); a soft hyphen goes. Chinese and Japanese lines
  // join without a space.
  function joinLines(a, b) {
    if (a.endsWith('\u00ad')) return a.slice(0, -1) + b;
    if (/\p{L}-$/u.test(a) && /^\p{Ll}/u.test(b)) return a + b;
    if (CJK.test(a.slice(-1)) || CJK.test(b[0])) return a + b;
    return `${a} ${b}`;
  }

  // Very long paragraphs (or text with no paragraph breaks found) in parts of
  // whole sentences, so each part translates and reads in reasonable time.
  function splitLong(text) {
    if (text.length <= MAX_BLOCK_CHARS) return [text];
    const sentences = text.match(/[^.!?。！？．]+(?:[.!?。！？．]+["”’)\]]*\s*|$)/g) || [text];
    const parts = [];
    let part = '';
    for (const s of sentences) {
      if (part && part.length + s.length > MAX_BLOCK_CHARS * 0.7 && sentenceBreak(part, s)) {
        parts.push(part.trim());
        part = '';
      }
      part += s;
    }
    if (part.trim()) parts.push(part.trim());
    // A single sentence longer than the limit stays whole.
    return parts;
  }

  // Whether a sentence really ends between before and after: not at an
  // abbreviation or an initial ("Jr., both", "Dr. Bart", "John D.
  // Rockefeller"), and not where the text goes on in lower case.
  const ABBREVIATION =
    /(?:^|[\s(“"‘'.])(?:\p{Lu}|Mr|Mrs|Ms|Dr|St|Jr|Sr|Mt|Ft|Gen|Col|Capt|Lt|Sgt|Rev|Prof|Gov|Sen|Rep|Hon|Inc|Co|Corp|Ltd|Bros|No|vs)\.\s*$/u;
  function sentenceBreak(before, after) {
    return !ABBREVIATION.test(before) && !/^[\s"“‘'(\[]*[\p{Ll},;:]/u.test(after);
  }

  return { pdfSections, pageLines, sectionBlocks, splitLong };
})();

if (typeof module !== 'undefined') module.exports = PdfText;
