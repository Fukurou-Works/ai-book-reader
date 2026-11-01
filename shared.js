// Loaded by background.js (importScripts), popup.html, options.html and the
// page script.

// locale: Azure Speech locale. voice: default Azure neural voice.
// sample: sentence for the "Play sample" button in settings.
const LANGUAGES = [
  { name: 'Simplified Chinese', locale: 'zh-CN', voice: 'zh-CN-XiaoxiaoNeural', sample: '你好，这是朗读声音的示例。' },
  { name: 'Traditional Chinese', locale: 'zh-TW', voice: 'zh-TW-HsiaoChenNeural', sample: '你好，這是朗讀聲音的範例。' },
  { name: 'English', locale: 'en-US', voice: 'en-US-JennyNeural', sample: 'Hello, this is a sample of the reading voice.' },
  { name: 'Japanese', locale: 'ja-JP', voice: 'ja-JP-NanamiNeural', sample: 'こんにちは、これは読み上げ音声のサンプルです。' },
  { name: 'Korean', locale: 'ko-KR', voice: 'ko-KR-SunHiNeural', sample: '안녕하세요, 읽기 음성 샘플입니다.' },
  { name: 'Spanish', locale: 'es-ES', voice: 'es-ES-ElviraNeural', sample: 'Hola, esta es una muestra de la voz de lectura.' },
  { name: 'French', locale: 'fr-FR', voice: 'fr-FR-DeniseNeural', sample: 'Bonjour, voici un exemple de la voix de lecture.' },
  { name: 'German', locale: 'de-DE', voice: 'de-DE-KatjaNeural', sample: 'Hallo, das ist ein Beispiel für die Vorlesestimme.' },
  { name: 'Portuguese', locale: 'pt-BR', voice: 'pt-BR-FranciscaNeural', sample: 'Olá, este é um exemplo da voz de leitura.' },
  { name: 'Italian', locale: 'it-IT', voice: 'it-IT-ElsaNeural', sample: 'Ciao, questo è un esempio della voce di lettura.' },
  { name: 'Russian', locale: 'ru-RU', voice: 'ru-RU-SvetlanaNeural', sample: 'Здравствуйте, это пример голоса для чтения.' },
  { name: 'Vietnamese', locale: 'vi-VN', voice: 'vi-VN-HoaiMyNeural', sample: 'Xin chào, đây là mẫu giọng đọc.' },
  { name: 'Thai', locale: 'th-TH', voice: 'th-TH-PremwadeeNeural', sample: 'สวัสดี นี่คือตัวอย่างเสียงอ่าน' },
  { name: 'Indonesian', locale: 'id-ID', voice: 'id-ID-GadisNeural', sample: 'Halo, ini contoh suara pembaca.' },
  { name: 'Arabic', locale: 'ar-SA', voice: 'ar-SA-ZariyahNeural', sample: 'مرحبًا، هذا نموذج لصوت القراءة.' },
  { name: 'Hindi', locale: 'hi-IN', voice: 'hi-IN-SwaraNeural', sample: 'नमस्ते, यह पढ़ने वाली आवाज़ का एक नमूना है।' },
  { name: 'Turkish', locale: 'tr-TR', voice: 'tr-TR-EmelNeural', sample: 'Merhaba, bu okuma sesinin bir örneğidir.' },
];

// provider "anthropic" uses the Claude Messages API; "openai" uses any
// OpenAI-compatible /chat/completions endpoint.
const PRESETS = {
  anthropic: { label: 'Anthropic (Claude)', provider: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-5' },
  openai: { label: 'OpenAI', provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: '' },
  deepseek: { label: 'DeepSeek', provider: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  openrouter: { label: 'OpenRouter', provider: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: '' },
  custom: { label: 'Other OpenAI-compatible service', provider: 'openai', baseUrl: '', model: '' },
};

const DEFAULT_SETTINGS = {
  preset: 'anthropic',
  provider: 'anthropic',
  baseUrl: 'https://api.anthropic.com/v1',
  apiKey: '',
  model: 'claude-sonnet-5-5',
  targetLang: 'Simplified Chinese',
  // Translate every chapter as soon as it opens.
  autoTranslate: false,
  azureRegion: 'eastus',
  azureKey: '',
  // Optional, e.g. https://chinaeast2.tts.speech.azure.cn. Empty means
  // https://<region>.tts.speech.microsoft.com.
  azureEndpoint: '',
  // Chosen voice per target language name. Missing means the language default.
  voiceByLang: {},
  // Voice speed Azure synthesizes at, 0.5..2 (1 = the voice's normal pace).
  speechRate: 1,
  // Scroll the page to keep the paragraph being read in view.
  followVoice: true,
  // Which parts of a site to translate, see ruleFor.
  siteRules: [],
};

// Site rules: { pattern, include: [selectors], exclude: [selectors], keepAuto }.
// include replaces the automatically found article (keepAuto keeps it too);
// exclude leaves sections out. Patterns: "example.com" is the whole site,
// "*.example.com" its subdomains, "example.com/blog/*" the pages under /blog,
// "example.com/about" one page. The longest matching pattern wins.
function ruleFor(rules, url) {
  let best = null;
  let bestLength = 0;
  for (const rule of rules || []) {
    const pattern = normalizePattern(rule.pattern);
    if (!pattern) continue;
    const target = pattern.includes('/') ? url.hostname + url.pathname.replace(/\/$/, '') : url.hostname;
    const re = new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
    if (re.test(target) && pattern.length > bestLength) [best, bestLength] = [rule, pattern.length];
  }
  return best;
}

function normalizePattern(pattern) {
  return (pattern || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
}

// Patterns the picker writes for the open page.
function sitePattern(url) {
  return url.hostname;
}

function pagePattern(url) {
  return url.hostname + url.pathname.replace(/\/+$/, '');
}

function getSettings() {
  return chrome.storage.local.get(DEFAULT_SETTINGS);
}

function langInfo(name) {
  return LANGUAGES.find((lang) => lang.name === name) || LANGUAGES[0];
}

// Whether a language code Chrome detected ("en", "zh-CN", "zh-Hant", ...) is
// the target language. Simplified and Traditional Chinese count as different.
function isTargetLanguage(code, targetName) {
  if (!code) return false;
  const target = langInfo(targetName).locale;
  const base = (c) => c.toLowerCase().split('-')[0];
  const traditional = (c) => /hant|tw|hk|mo/i.test(c);
  return base(code) === base(target) && (base(code) !== 'zh' || traditional(code) === traditional(target));
}

function voiceFor(settings) {
  return settings.voiceByLang?.[settings.targetLang] || langInfo(settings.targetLang).voice;
}

function azureBase(settings) {
  const custom = settings.azureEndpoint?.trim().replace(/\/+$/, '');
  if (custom) {
    // The portal shows the general Cognitive Services endpoint, but speech
    // synthesis lives on its own host.
    const regional = custom.match(/^https:\/\/([a-z0-9]+)\.api\.cognitive\.microsoft\.com$/i);
    if (regional) return `https://${regional[1].toLowerCase()}.tts.speech.microsoft.com`;
    // Resources with a custom subdomain serve speech synthesis under /tts.
    if (/^https:\/\/[^/]+\.cognitiveservices\.azure\.com$/i.test(custom)) return `${custom}/tts`;
    return custom;
  }
  return `https://${settings.azureRegion.trim().toLowerCase()}.tts.speech.microsoft.com`;
}

// The page script runs on these sites by itself. Elsewhere it is injected
// when first needed (the popup or the shortcut gives access to the tab), or
// registered for a site the user turned on.
const BUILT_IN_HOSTS = ['learning.oreilly.com', 'weread.qq.com'];
const READER_FILES = { js: ['shared.js', 'reader.js'], css: ['reader.css'] };

async function commandTab(tabId, type) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type });
  } catch {
    await chrome.scripting.insertCSS({ target: { tabId }, files: READER_FILES.css });
    await chrome.scripting.executeScript({ target: { tabId }, files: READER_FILES.js });
    return chrome.tabs.sendMessage(tabId, { type });
  }
}

function siteScriptId(origin) {
  return `site:${origin}`;
}

// Chrome keeps a PDF's own address in the tab, so most end in .pdf.
function isPdfUrl(url) {
  try {
    const u = new URL(url);
    return /^(https?|file):$/.test(u.protocol) && /\.pdf$/i.test(u.pathname);
  } catch {
    return false;
  }
}
