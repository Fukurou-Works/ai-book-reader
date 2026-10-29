// Shows the active tab's article, as the page script found it: each block's
// text and translation, the block being read, and the reading controls. The
// page script does the work; this connects to it and follows the tab.
const $ = (id) => document.getElementById(id);

let port = null;
let tabId = null;
let reading = -1;
// Reading started here plays here: Chrome lets a page play sound only after a
// click in it, and a click in the side panel doesn't count for the tab.
let audioCtx = null;
let source = null;

attach();
chrome.tabs.onActivated.addListener(attach);
// The page script may not be there yet (a page still loading, or another
// site before the popup starts it), and goes away when the page reloads.
setInterval(() => port || attach(), 2000);

async function attach() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || (tab.id === tabId && port)) return;
  connect(tab.id);
}

function connect(id) {
  port?.disconnect();
  tabId = id;
  const p = chrome.tabs.connect(id, { name: 'side', frameId: 0 });
  port = p;
  p.onMessage.addListener(onMessage);
  p.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port !== p) return;
    port = null;
    showEmpty('No article on this page. On sites other than O\'Reilly and WeRead, start AI Book Reader from its toolbar button first.');
  });
}

function onMessage(msg) {
  if (msg.type === 'audio') return playClip(msg);
  if (msg.type === 'audioPause') return audioCtx?.suspend();
  if (msg.type === 'audioResume') return audioCtx?.resume();
  if (msg.type === 'audioStop') return stopClip();
  const { state, blocks } = msg;
  if (blocks) renderBlocks(blocks);
  $('title').textContent = state.title || 'AI Book Reader';
  $('play').textContent = state.reading && !state.reading.paused ? '❚❚' : '▶';
  $('stop').hidden = !state.reading;
  $('translate').textContent = state.translateOn ? 'Hide translation' : 'Translate';
  $('translate').hidden = !!state.sameLang || !state.found;
  $('play').disabled = !state.found;
  $('status').textContent = state.status;
  $('status').classList.toggle('error', !!state.error);
  if (!state.found) showEmpty('Waiting for the article on this page...');
  markReading(state.reading ? state.reading.index : -1);
}

function renderBlocks(blocks) {
  const main = $('blocks');
  main.replaceChildren();
  blocks.forEach((b, i) => {
    const el = document.createElement('div');
    el.className = `block${b.heading ? ' heading' : ''}`;
    el.dataset.i = i;
    const from = document.createElement('button');
    from.className = 'from';
    from.type = 'button';
    from.title = 'Read aloud from here';
    from.textContent = '▶';
    el.append(from, inline(b.text));
    if (b.tr) {
      const tr = document.createElement('div');
      tr.className = 'tr';
      tr.append(inline(b.tr));
      el.append(tr);
    }
    main.append(el);
  });
  $('empty').textContent = '';
  const was = reading;
  reading = -1;
  markReading(was, false);
}

// Inline code comes in backticks.
function inline(text) {
  const span = document.createElement('span');
  for (const part of text.split(/(`[^`]+`)/)) {
    if (/^`[^`]+`$/.test(part)) span.appendChild(document.createElement('code')).textContent = part.slice(1, -1);
    else span.append(part);
  }
  return span;
}

function markReading(i, scroll = true) {
  if (i === reading) return;
  document.querySelector('.block.reading')?.classList.remove('reading');
  reading = i;
  const el = document.querySelector(`.block[data-i="${i}"]`);
  if (!el) return;
  el.classList.add('reading');
  if (scroll) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function showEmpty(text) {
  $('blocks').replaceChildren();
  $('empty').textContent = text;
  reading = -1;
}

async function playClip({ id, audio }) {
  stopClip();
  audioCtx ||= new AudioContext();
  const data = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0)).buffer;
  const buffer = await audioCtx.decodeAudioData(data);
  const node = audioCtx.createBufferSource();
  node.buffer = buffer;
  node.connect(audioCtx.destination);
  node.onended = () => {
    if (source !== node) return;
    source = null;
    port?.postMessage({ type: 'ended', id });
  };
  source = node;
  node.start();
}

function stopClip() {
  const node = source;
  source = null;
  try {
    node?.stop();
  } catch {}
  audioCtx?.resume();
}

function send(type, extra = {}) {
  port?.postMessage({ type, ...extra });
}

// Starting to read: the click lets this page play sound.
function startAudio() {
  audioCtx ||= new AudioContext();
  audioCtx.resume();
}

$('play').addEventListener('click', () => {
  startAudio();
  send('togglePlay');
});
$('stop').addEventListener('click', () => send('stop'));
$('translate').addEventListener('click', () => send('toggleTranslate'));
$('blocks').addEventListener('click', (event) => {
  const button = event.target.closest('.from');
  if (!button) return;
  startAudio();
  send('play', { index: Number(button.parentElement.dataset.i) });
});
