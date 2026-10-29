const $ = (id) => document.getElementById(id);

let tabId = null;
let windowId = null;
let origin = null;
let state = null;

init();

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id;
  windowId = tab?.windowId;
  const settings = await getSettings();

  for (const lang of LANGUAGES) $('lang').add(new Option(lang.name, lang.name));
  $('lang').value = settings.targetLang;
  $('speechRate').value = settings.speechRate;
  showSpeechRate();

  // Translating needs the AI key; reading aloud, the Azure key.
  if (!settings.apiKey && !settings.azureKey) {
    disable();
    setStatus('Add your AI key and Azure Speech key in Settings first.', true);
    return;
  }
  const url = new URL(tab?.url || 'about:blank');
  if (!/^https?:$/.test(url.protocol) || url.hostname === 'chromewebstore.google.com') {
    disable();
    setStatus('Chrome does not let extensions work on this page.');
    return;
  }
  origin = url.origin;
  $('rules').hidden = false;
  // WeRead's pages are a canvas: there are no sections to pick.
  $('pick').hidden = url.hostname === 'weread.qq.com';
  if (!BUILT_IN_HOSTS.includes(url.hostname)) showAlways();
  await refresh();
  setInterval(refresh, 1000);
}

// Before the page script is injected there is nothing to ask; the buttons
// inject it.
async function refresh() {
  try {
    state = await chrome.tabs.sendMessage(tabId, { type: 'getState' });
  } catch {
    state = null;
  }
  render();
}

$('translate').addEventListener('click', () => command('toggleTranslate'));

// Shows the page's text, translations and reading controls beside the page.
// Opened straight from the click: Chrome allows it only during one.
$('side').addEventListener('click', () => {
  chrome.sidePanel.open({ windowId }).then(() => window.close());
});
$('play').addEventListener('click', () => command('togglePlay'));

// The picker works on the page, so the popup gets out of the way.
$('pick').addEventListener('click', async () => {
  await command('pick');
  window.close();
});

$('rules').addEventListener('click', (event) => {
  event.preventDefault();
  chrome.tabs.create({ url: `${chrome.runtime.getURL('options.html')}#site=${encodeURIComponent(new URL(origin).hostname)}` });
});

async function command(type) {
  try {
    state = await commandTab(tabId, type);
  } catch (err) {
    setStatus(`Could not start on this page: ${err.message}`, true);
    return;
  }
  render();
}

$('lang').addEventListener('change', () => {
  // The tab reloads its translations itself when the language changes.
  chrome.storage.local.set({ targetLang: $('lang').value });
});

// Saved on release only: each change makes the tab remake its voice clips.
$('speechRate').addEventListener('input', showSpeechRate);
$('speechRate').addEventListener('change', () => {
  chrome.storage.local.set({ speechRate: Number($('speechRate').value) });
});

function showSpeechRate() {
  $('speechRateValue').textContent = `${Number($('speechRate').value).toFixed(1)}x`;
}

// "Always run" registers the page script for the site, which needs the
// site's permission.
async function showAlways() {
  $('site').textContent = new URL(origin).hostname;
  const found = await chrome.scripting.getRegisteredContentScripts({ ids: [siteScriptId(origin)] });
  $('always').checked = found.length > 0;
  $('alwaysRow').hidden = false;
}

$('always').addEventListener('change', async () => {
  const origins = [`${origin}/*`];
  const id = siteScriptId(origin);
  if ($('always').checked) {
    if (!(await chrome.permissions.request({ origins }))) {
      $('always').checked = false;
      return;
    }
    await chrome.scripting.registerContentScripts([
      { id, matches: origins, js: READER_FILES.js, css: READER_FILES.css, runAt: 'document_idle' },
    ]);
  } else {
    await chrome.scripting.unregisterContentScripts({ ids: [id] }).catch(() => {});
    await chrome.permissions.remove({ origins });
  }
});

$('settings').addEventListener('click', (event) => {
  event.preventDefault();
  chrome.runtime.openOptionsPage();
});

function render() {
  $('translate').disabled = $('play').disabled = $('pick').disabled = false;
  $('ruleHint').textContent = state?.rule ? `Using the site rule for ${state.rule}.` : '';
  if (!state) {
    $('translate').textContent = 'Translate this page';
    $('play').textContent = 'Read aloud';
    return setStatus('');
  }
  if (!state.found) {
    $('translate').disabled = $('play').disabled = true;
    return setStatus('No article found on this page. Use "Pick sections" to choose what to translate.');
  }
  $('translate').textContent = state.translateOn ? 'Hide translation' : 'Translate this page';
  $('translate').disabled = !!state.sameLang;
  $('play').textContent = !state.reading ? 'Read aloud' : state.reading.paused ? 'Resume reading' : 'Pause reading';
  if (state.error) return setStatus(state.error, true);
  if (state.reading) return setStatus(`Reading block ${state.reading.index + 1} of ${state.total}.`);
  if (state.sameLang) return setStatus(`This page is already in ${state.sameLang}, so it is read as it is.`);
  if (!state.translateOn) return setStatus('');
  setStatus(state.translated < state.total ? `Translated ${state.translated} of ${state.total} blocks...` : 'All translated.');
}

function disable() {
  $('translate').disabled = $('play').disabled = $('pick').disabled = true;
}

function setStatus(text, isError = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', isError);
}
