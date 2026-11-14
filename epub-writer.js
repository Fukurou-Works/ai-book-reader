// Writes an EPUB 3 file: the pages (XHTML body markup), the pictures and the
// cover, with a package file and a table of contents, zipped. Used by
// oreilly-import.js to send an O'Reilly book to Fukurou Library, which reads
// it like any EPUB upload. Runs in the browser and in Node 18+.
//
// EpubWriter.build(book) -> Promise<Blob>, where book is
//   { id, title, authors: [], language, publisher?, modified?: Date,
//     pages: [{ file: 'p0001.xhtml', title, body }],
//     images: [{ file: 'images/i0001.png', type: 'image/png', data: Uint8Array }],
//     cover?: { file, type, data } }
const EpubWriter = (() => {
  const XHTML = 'application/xhtml+xml';

  function esc(text) {
    return String(text).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);
  }

  function page(title, body, lang) {
    return (
      '<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n' +
      `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${esc(lang)}" xml:lang="${esc(lang)}">\n` +
      `<head><meta charset="utf-8"/><title>${esc(title)}</title></head>\n<body>\n${body}\n</body>\n</html>\n`
    );
  }

  function nav(book) {
    const items = book.pages.map((p) => `<li><a href="${esc(p.file)}">${esc(p.title)}</a></li>`).join('\n');
    return page(book.title, `<nav epub:type="toc" id="toc"><h1>Contents</h1>\n<ol>\n${items}\n</ol>\n</nav>`, book.language);
  }

  function opf(book) {
    const modified = (book.modified || new Date()).toISOString().replace(/\.\d+Z$/, 'Z');
    const meta = [
      `<dc:identifier id="book-id">${esc(book.id)}</dc:identifier>`,
      `<dc:title>${esc(book.title)}</dc:title>`,
      ...book.authors.map((a) => `<dc:creator>${esc(a)}</dc:creator>`),
      `<dc:language>${esc(book.language)}</dc:language>`,
      ...(book.publisher ? [`<dc:publisher>${esc(book.publisher)}</dc:publisher>`] : []),
      `<meta property="dcterms:modified">${modified}</meta>`,
      ...(book.cover ? ['<meta name="cover" content="cover-image"/>'] : []),
    ];
    const items = [
      `<item id="nav" href="nav.xhtml" media-type="${XHTML}" properties="nav"/>`,
      ...(book.cover ? [`<item id="cover-image" href="${esc(book.cover.file)}" media-type="${esc(book.cover.type)}" properties="cover-image"/>`] : []),
      ...book.pages.map((p, i) => `<item id="page${i + 1}" href="${esc(p.file)}" media-type="${XHTML}"/>`),
      ...book.images.map((img, i) => `<item id="image${i + 1}" href="${esc(img.file)}" media-type="${esc(img.type)}"/>`),
    ];
    const spine = book.pages.map((_, i) => `<itemref idref="page${i + 1}"/>`);
    return (
      '<?xml version="1.0" encoding="utf-8"?>\n' +
      '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id">\n' +
      `<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n${meta.join('\n')}\n</metadata>\n` +
      `<manifest>\n${items.join('\n')}\n</manifest>\n` +
      `<spine>\n${spine.join('\n')}\n</spine>\n` +
      '</package>\n'
    );
  }

  const CONTAINER =
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n' +
    '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>\n' +
    '</container>\n';

  async function build(book) {
    const text = (path, data) => ({ path, data: new TextEncoder().encode(data), compress: true });
    return zip([
      // First and not compressed, so the file says what it is.
      { path: 'mimetype', data: new TextEncoder().encode('application/epub+zip'), compress: false },
      text('META-INF/container.xml', CONTAINER),
      text('OEBPS/content.opf', opf(book)),
      text('OEBPS/nav.xhtml', nav(book)),
      ...book.pages.map((p) => text(`OEBPS/${p.file}`, page(p.title, p.body, book.language))),
      // Pictures are compressed already.
      ...(book.cover ? [{ path: `OEBPS/${book.cover.file}`, data: book.cover.data, compress: false }] : []),
      ...book.images.map((img) => ({ path: `OEBPS/${img.file}`, data: img.data, compress: false })),
    ]);
  }

  // ---------- zip ----------

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  async function deflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // files: [{ path, data: Uint8Array, compress }] -> Blob. Names are UTF-8.
  async function zip(files) {
    const now = new Date();
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const parts = [];
    const central = [];
    let offset = 0;
    for (const file of files) {
      const name = new TextEncoder().encode(file.path);
      const crc = crc32(file.data);
      const packed = file.compress ? await deflate(file.data) : file.data;
      const method = file.compress ? 8 : 0;
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true); // UTF-8 names
      local.setUint16(8, method, true);
      local.setUint16(10, time, true);
      local.setUint16(12, date, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, packed.length, true);
      local.setUint32(22, file.data.length, true);
      local.setUint16(26, name.length, true);
      local.setUint16(28, 0, true);
      parts.push(new Uint8Array(local.buffer), name, packed);

      const entry = new DataView(new ArrayBuffer(46));
      entry.setUint32(0, 0x02014b50, true);
      entry.setUint16(4, 20, true);
      entry.setUint16(6, 20, true);
      entry.setUint16(8, 0x0800, true);
      entry.setUint16(10, method, true);
      entry.setUint16(12, time, true);
      entry.setUint16(14, date, true);
      entry.setUint32(16, crc, true);
      entry.setUint32(20, packed.length, true);
      entry.setUint32(24, file.data.length, true);
      entry.setUint16(28, name.length, true);
      entry.setUint32(42, offset, true);
      central.push(new Uint8Array(entry.buffer), name);
      offset += 30 + name.length + packed.length;
    }
    const size = central.reduce((n, part) => n + part.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/epub+zip' });
  }

  return { build, zip, crc32, esc };
})();
