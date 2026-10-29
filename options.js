const $ = (id) => document.getElementById(id);
const CLAUDE_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'];

let voiceByLang = {};
let voices = []; // from Azure, once loaded

init();

async function init() {
  for (const [key, preset] of Object.entries(PRESETS)) $('preset').add(new Option(preset.label, key));
  for (const lang of LANGUAGES) $('targetLang').add(new Option(lang.name, lang.name));

  const settings = await getSettings();
  for (const key of ['preset', 'baseUrl', 'apiKey', 'model', 'targetLang', 'azureRegion', 'azureKey', 'azureEndpoint']) {
    $(key).value = settings[key];
  }
  $('autoTranslate').checked = settings.autoTranslate;
  $('followVoice').checked = settings.followVoice;
  $('speechRate').value = settings.speechRate;
  voiceByLang = { ...settings.voiceByLang };
  updateModelList();
  updateRanges();
  renderVoices();
  settings.siteRules.forEach((rule) => addRule(rule));
  openSiteFromHash();
}

// ---------- site rules ----------

$('addRule').addEventListener('click', () => addRule({}).querySelector('.pattern').focus());

function addRule(rule) {
  const card = document.createElement('div');
  card.className = 'rule';
  card.innerHTML = `
    <label>Site or page</label>
    <input class="pattern" placeholder="example.com" />
    <label>Sections to translate (CSS selectors, one per line)</label>
    <textarea class="include" placeholder="Empty: the automatically found article"></textarea>
    <label class="check"><input class="keepAuto" type="checkbox" /> Also translate the automatically found article</label>
    <label>Sections to leave out (CSS selectors, one per line)</label>
    <textarea class="exclude"></textarea>
    <button type="button" class="remove">Remove rule</button>`;
  card.querySelector('.pattern').value = rule.pattern || '';
  card.querySelector('.include').value = (rule.include || []).join('\n');
  card.querySelector('.exclude').value = (rule.exclude || []).join('\n');
  card.querySelector('.keepAuto').checked = !!rule.keepAuto;
  card.querySelector('.remove').addEventListener('click', () => card.remove());
  $('rules').append(card);
  return card;
}

// The popup's "Site rules" link opens options.html#site=<host>.
function openSiteFromHash() {
  const site = new URLSearchParams(location.hash.slice(1)).get('site');
  if (!site) return;
  const cards = [...document.querySelectorAll('.rule')];
  const card =
    cards.find((c) => normalizePattern(c.querySelector('.pattern').value) === site) ||
    cards.find((c) => normalizePattern(c.querySelector('.pattern').value).startsWith(`${site}/`)) ||
    addRule({ pattern: site });
  card.scrollIntoView({ block: 'center' });
  card.querySelector('.include').focus();
}

// Throws with a message naming the bad selector.
function readRules() {
  const lines = (card, cls) =>
    card.querySelector(cls).value.split('\n').map((s) => s.trim()).filter(Boolean);
  const rules = [];
  for (const card of document.querySelectorAll('.rule')) {
    const rule = {
      pattern: normalizePattern(card.querySelector('.pattern').value),
      include: lines(card, '.include'),
      exclude: lines(card, '.exclude'),
      keepAuto: card.querySelector('.keepAuto').checked,
    };
    if (!rule.pattern && !rule.include.length && !rule.exclude.length) continue;
    if (!rule.pattern) throw new Error('Each site rule needs a site or page.');
    for (const selector of [...rule.include, ...rule.exclude]) {
      try {
        document.createDocumentFragment().querySelector(selector);
      } catch {
        throw new Error(`Not a valid CSS selector: ${selector}`);
      }
    }
    rules.push(rule);
  }
  return rules;
}

$('preset').addEventListener('change', () => {
  const preset = PRESETS[$('preset').value];
  $('baseUrl').value = preset.baseUrl;
  $('model').value = preset.model;
  updateModelList();
});

$('targetLang').addEventListener('change', renderVoices);
$('voice').addEventListener('change', () => {
  voiceByLang[$('targetLang').value] = $('voice').value;
});
$('speechRate').addEventListener('input', updateRanges);

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  let siteRules;
  try {
    siteRules = readRules();
  } catch (err) {
    return setStatus(err.message, true);
  }
  if (!(await requestHostAccess())) return;
  await chrome.storage.local.set({ ...readForm(), siteRules });
  setStatus('Saved.');
});

$('test').addEventListener('click', async () => {
  if (!$('form').reportValidity() || !(await requestHostAccess())) return;
  setStatus('Testing translation...');
  const res = await chrome.runtime.sendMessage({ type: 'test', settings: readForm() });
  if (res?.ok) setStatus(`Works: "${res.result}"`);
  else setStatus(res?.error || 'Test failed', true);
});

$('loadVoices').addEventListener('click', async () => {
  if (!checkAzureFields() || !(await requestHostAccess())) return;
  setStatus('Loading voices...');
  const res = await chrome.runtime.sendMessage({ type: 'voices', settings: readForm() });
  if (!res?.ok) return setStatus(res?.error || 'Could not load voices', true);
  voices = res.result;
  renderVoices();
  setStatus(`Loaded ${voices.length} voices.`);
});

$('sample').addEventListener('click', async () => {
  if (!checkAzureFields() || !(await requestHostAccess())) return;
  setStatus('Synthesizing sample...');
  const res = await chrome.runtime.sendMessage({ type: 'testVoice', settings: readForm() });
  if (!res?.ok) return setStatus(res?.error || 'Voice test failed', true);
  const bytes = Uint8Array.from(atob(res.result.audio), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: res.result.mime }));
  const audio = new Audio(url);
  audio.onended = () => URL.revokeObjectURL(url);
  await audio.play();
  setStatus('Playing sample.');
});

// Voices for the chosen language: its own locale first, then multilingual
// voices that can also speak it.
function renderVoices() {
  const lang = langInfo($('targetLang').value);
  const chosen = voiceByLang[lang.name] || lang.voice;
  const select = $('voice');
  select.replaceChildren();
  const native = voices.filter((v) => v.locale === lang.locale);
  const multi = voices.filter((v) => v.locale !== lang.locale && v.secondary.includes(lang.locale));
  const option = (v) => new Option(`${v.label} (${v.gender}, ${v.name})`, v.name);
  if (!native.some((v) => v.name === chosen) && !multi.some((v) => v.name === chosen)) {
    select.add(new Option(voices.length ? chosen : `${chosen} (press Load voices to see all)`, chosen));
  }
  native.forEach((v) => select.add(option(v)));
  if (multi.length) {
    const group = document.createElement('optgroup');
    group.label = 'Multilingual voices';
    multi.forEach((v) => group.appendChild(option(v)));
    select.add(group);
  }
  select.value = chosen;
}

function readForm() {
  return {
    preset: $('preset').value,
    provider: PRESETS[$('preset').value].provider,
    baseUrl: $('baseUrl').value.trim(),
    apiKey: $('apiKey').value.trim(),
    model: $('model').value.trim(),
    targetLang: $('targetLang').value,
    autoTranslate: $('autoTranslate').checked,
    azureRegion: $('azureRegion').value.trim(),
    azureKey: $('azureKey').value.trim(),
    azureEndpoint: $('azureEndpoint').value.trim(),
    voiceByLang: { ...voiceByLang },
    speechRate: Number($('speechRate').value),
    followVoice: $('followVoice').checked,
  };
}

function checkAzureFields() {
  if ($('azureKey').value.trim() && ($('azureRegion').value.trim() || $('azureEndpoint').value.trim())) return true;
  setStatus('Fill in the Azure region and key first.', true);
  return false;
}

// The service worker needs host access to the AI and Azure origins. Must be
// called before any other await so it still counts as part of the click.
async function requestHostAccess() {
  const origins = [];
  try {
    origins.push(`${new URL($('baseUrl').value.trim()).origin}/*`);
  } catch {
    setStatus('API base URL is not a valid URL.', true);
    return false;
  }
  try {
    origins.push(`${new URL(azureBase(readForm())).origin}/*`);
  } catch {
    setStatus('Azure region or endpoint is not valid.', true);
    return false;
  }
  const granted = await chrome.permissions.request({ origins });
  if (!granted) setStatus('Access to the AI and Azure addresses is needed to call them.', true);
  return granted;
}

function updateModelList() {
  const models = PRESETS[$('preset').value].provider === 'anthropic' ? CLAUDE_MODELS : [];
  $('models').replaceChildren(...models.map((m) => new Option(m, m)));
}

function updateRanges() {
  $('speechRateValue').textContent = `${Number($('speechRate').value).toFixed(1)}x`;
}

function setStatus(text, isError = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', isError);
}
