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
  // The side panel's font: an id from PANEL_FONTS, or 'other' for
  // panelFontName.
  panelFont: 'default',
  panelFontName: '',
};

// Fonts for the side panel's text. A font must be installed on the computer;
// Chrome finds it by any of the family names listed (fonts register different
// names in Chinese and English, and on Windows and Mac).
//
// Tsanger's 今楷 fonts come in five weights, W01 (the thinnest) to W05 (the
// boldest), as five files that share one family name and all claim the
// normal weight. By that family name Chrome picks the boldest, and by names
// like "仓耳今楷04 W03" it finds only some of them, so each weight is loaded
// by its own full name instead (local() in a FontFace, see panelFontInfo).
// `family` groups the weights in the side panel's list.
const TSANGER_WEIGHTS = ['W01', 'W02', 'W03', 'W04', 'W05'];
const tsangerFonts = (n) =>
  TSANGER_WEIGHTS.map((w) => ({
    id: `jinkai${n}-${w.toLowerCase()}`,
    name: `仓耳今楷${n} ${w}`,
    family: `仓耳今楷${n}`,
    local: [`TsangerJinKai${n}-${w}`, `仓耳今楷${n} ${w}`, `TsangerJinKai${n} ${w}`],
  }));

const PANEL_FONTS = [
  { id: 'default', name: 'Default', stack: '' },
  { id: 'source-han-serif', name: '思源宋体', stack: '"Source Han Serif SC", "Source Han Serif CN", "Noto Serif SC", "Noto Serif CJK SC", "思源宋体"' },
  { id: 'source-han-sans', name: '思源黑体', stack: '"Source Han Sans SC", "Source Han Sans CN", "Noto Sans SC", "Noto Sans CJK SC", "思源黑体"' },
  { id: 'yahei', name: '微软雅黑', stack: '"Microsoft YaHei", "微软雅黑"' },
  { id: 'song', name: '宋体', stack: '"SimSun", "宋体", "Songti SC", "STSong"' },
  { id: 'kai', name: '楷体', stack: '"KaiTi", "楷体", "STKaiti", "Kaiti SC"' },
  { id: 'fangsong', name: '仿宋', stack: '"FangSong", "仿宋", "STFangsong"' },
  { id: 'wenkai', name: '霞鹜文楷', stack: '"LXGW WenKai", "LXGW WenKai Screen", "霞鹜文楷", "霞鹜文楷 屏幕阅读版"' },
  ...tsangerFonts('04'),
  ...tsangerFonts('05'),
];

// The chosen font as { stack, installed }: the CSS font-family list ('' for
// the default) and whether the font is on this computer. Fonts loaded by
// their full names are registered in this page as "AI Reader <id>". A name
// typed in the settings is tried as a family name and as a full name.
async function panelFontInfo(settings) {
  if (settings.panelFont === 'other') {
    const name = (settings.panelFontName || '').replace(/["\\;{}]/g, '').trim();
    if (!name) return { stack: '', installed: true };
    const family = `AI Reader ${name}`;
    const byFullName = await loadPanelFace(family, [name]);
    return { stack: `"${name}", "${family}"`, installed: byFullName || fontInstalled(`"${name}"`) };
  }
  const preset = PANEL_FONTS.find((f) => f.id === settings.panelFont);
  if (preset?.local) {
    const family = `AI Reader ${preset.id}`;
    return { stack: `"${family}"`, installed: await loadPanelFace(family, preset.local) };
  }
  const stack = preset?.stack || '';
  return { stack, installed: fontInstalled(stack) };
}

// Loads an installed font by its full (or PostScript) names into this page as
// `family`. Resolves to whether it was found.
const panelFaces = new Map();
function loadPanelFace(family, names) {
  if (!panelFaces.has(family)) {
    const face = new FontFace(family, names.map((n) => `local("${n}")`).join(', '));
    const found = face.load().then(
      () => (document.fonts.add(face), true),
      () => false,
    );
    panelFaces.set(family, found);
  }
  return panelFaces.get(family);
}

// Whether a font in a font-family list is installed: text drawn with it has
// a different width than with the generic font alone. (CSS can't tell: a
// missing font just falls back.)
function fontInstalled(stack) {
  if (!stack) return true;
  const ctx = new OffscreenCanvas(1, 1).getContext('2d');
  const sample = '春眠不觉晓，处处闻啼鸟 The quick brown fox 0123';
  return ['monospace', 'serif'].some((base) => {
    ctx.font = `40px ${base}`;
    const plain = ctx.measureText(sample).width;
    ctx.font = `40px ${stack}, ${base}`;
    return ctx.measureText(sample).width !== plain;
  });
}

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

// ---------- EPUBs ----------

// The EPUB a page shows: the book of an EPUB reader (Bibi keeps it in
// B.Path), or an .epub file the page downloaded. Runs in the page's own
// world, in each frame.
function epubInPage() {
  const isEpub = (u) => {
    try {
      return /\.epub$/i.test(new URL(u, location.href).pathname);
    } catch {
      return false;
    }
  };
  try {
    const bibi = window.B?.Path;
    if (typeof bibi === 'string' && isEpub(bibi)) return new URL(bibi, location.href).href;
  } catch {}
  return performance.getEntriesByType('resource').map((e) => e.name).find(isEpub) || '';
}

// Needs the tab's site to be allowed (or the popup's click).
async function findEpub(tabId) {
  const results = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, world: 'MAIN', func: epubInPage });
  return results.map((r) => r.result).find(Boolean) || '';
}

// So the side panel knows which EPUB a tab shows (the last 20 tabs).
async function noteEpubTab(tab, url) {
  const { epubTabs = {} } = await chrome.storage.session.get('epubTabs');
  delete epubTabs[tab.id];
  const recent = Object.entries(epubTabs).slice(-19);
  await chrome.storage.session.set({ epubTabs: Object.fromEntries([...recent, [tab.id, { page: withoutHash(tab.url), url }]]) });
}

function withoutHash(url) {
  return url.replace(/#.*/, '');
}
