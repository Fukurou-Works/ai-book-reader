// Runs in WeRead's own JavaScript world from page start. WeRead draws each
// book page on a canvas, one character per fillText call. This records where
// every character lands and passes the pages on (to weread-capture.js), so
// the paragraph being read can be marked on the page.
(() => {
  const pages = new Map(); // canvas -> [[text, x, y, w, h]] in canvas pixels
  const proto = CanvasRenderingContext2D.prototype;
  const { fillText, clearRect } = proto;
  let timer = 0;

  proto.fillText = function (text, x, y, ...rest) {
    try {
      record(this, String(text), x, y);
    } catch {}
    return fillText.call(this, text, x, y, ...rest);
  };

  // WeRead clears the whole canvas before drawing the next page.
  proto.clearRect = function (x, y, w, h, ...rest) {
    const canvas = this.canvas;
    const m = this.getTransform();
    if (pages.has(canvas) && x <= 0 && y <= 0 && w * m.a >= canvas.width - 1 && h * m.d >= canvas.height - 1) {
      pages.set(canvas, []);
      schedule();
    }
    return clearRect.call(this, x, y, w, h, ...rest);
  };

  function record(ctx, text, x, y) {
    const canvas = ctx.canvas;
    if (!pages.has(canvas)) {
      if (!canvas.isConnected || !canvas.closest('.wr_canvasContainer')) return;
      pages.set(canvas, []);
    }
    const size = parseFloat(/([\d.]+)px/.exec(ctx.font)?.[1]) || 16;
    const top = { middle: y - size / 2, top: y, hanging: y, bottom: y - size, ideographic: y - size }[ctx.textBaseline] ?? y - size * 0.85;
    const m = ctx.getTransform();
    const width = ctx.measureText(text).width;
    pages.get(canvas).push([text, m.a * x + m.c * top + m.e, m.b * x + m.d * top + m.f, width * m.a, size * m.d]);
    schedule();
  }

  // Sent once drawing settles, in CSS pixels from each canvas's corner, in
  // page order.
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const canvases = [...document.querySelectorAll('.wr_canvasContainer canvas')];
      const out = canvases.map((canvas, index) => {
        const sx = canvas.clientWidth / canvas.width || 1;
        const sy = canvas.clientHeight / canvas.height || 1;
        const glyphs = (pages.get(canvas) || []).map(([t, x, y, w, h]) => [t, x * sx, y * sy, w * sx, h * sy]);
        return { index, glyphs };
      });
      postMessage({ source: 'air-weread-canvas', pages: out }, location.origin);
    }, 150);
  }
})();
