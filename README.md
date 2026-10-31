# AI Book Reader

A Chrome extension that finds the main article on a web page (or the open chapter of a book on `learning.oreilly.com` or `weread.qq.com`), translates it with an AI model (Claude by default), shows each translation under its original paragraph, and reads the translation aloud with an Azure Speech voice. A page that is already in the target language is not translated: it is read aloud as it is.

## What you need

- An AI API key: Anthropic (default model `claude-sonnet-5-5`), or any OpenAI-compatible service. Not needed to read pages already in your language.
- An Azure Speech resource: its key and region, from the resource's "Keys and Endpoint" page in the Azure portal. Not needed if you only translate.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick this folder.
3. Open the extension's **Settings**, fill in the AI key and the Azure region and key, then click **Save**. Chrome asks for access to those two services; allow it.
4. Optional: click **Load voices** to choose a different voice, and **Play sample** to hear it.
5. Reload any O'Reilly or WeRead tabs that were already open (other sites need no reload).

## Use

**O'Reilly books:** open a chapter. A small bar appears in the bottom-right corner.

**WeRead (微信读书) books:** open a book in the web reader (reload the tab after installing or updating the extension). WeRead draws its pages as a picture, so the chapter's text is shown in Chrome's side panel: click **Side panel** on the bar. A small **▶** sits beside the first line of each paragraph on the book page: click it to read aloud from that paragraph. While reading, the paragraph being read is marked yellow on the book page too, and the book turns its pages to follow the voice (with "Scroll to follow the voice" on). Turning the pages yourself (to look back, even into the chapter before) stops the book from following until you turn back to the yellow mark, the voice reads on into the pages you are on, or you start reading somewhere else. At the end of a chapter, reading goes on into the next one, until a locked chapter or the end of the book. If you stop reading there before the book has turned to the next chapter, the side panel goes back to the chapter the book shows.

**Other sites:** open an article and click **Translate this page** or **Read aloud** in the extension popup (or press **Alt+Shift+R**). The bar then appears on the page. To have the bar on every page of a site without the popup, tick **Always run on <site>** in the popup; Chrome asks for access to that site. Untick it to undo.

On the bar:
- **Translate** shows the translation under every heading, paragraph, list item, caption and table cell of the article, on a light teal panel so it stands apart from the original. **Hide translation** removes it. Translation stays on when you move to the next chapter or page within the site.
- **▶** reads the translation aloud, starting from the first paragraph on screen. The original being read turns yellow, and the page scrolls so the whole paragraph and its translation stay clear of the site's header and footer bars. **❚❚** pauses, **■** stops.
- Hover over any translation and click its **▶** to start reading from there.
- **Sections** opens the section picker (see below). Not shown on WeRead.
- **Side panel** opens the side panel (see below).
- If the page is already in the language you translate into, the bar says **Already in <language>**, the Translate button goes away, and **▶** reads the original text.

The extension popup has the same buttons, plus the language and the reading speed.

## Side panel

**Side panel** on the bar, or **Open side panel** in the popup, opens Chrome's side panel next to the page. It shows the article (or WeRead chapter) as the extension found it: every block with its translation under it, the block being read highlighted and kept in view. Hover a block and click its **▶** to read from there; the panel also has play/pause, stop and Translate, and **A−** / **A+** to change the text size in both tabs (kept for next time). It follows the tab you are on. Reading started from the side panel plays its sound there (Chrome only lets a page play sound after a click in that page), so closing the panel stops it.

The side panel has two tabs:

- **Text** (right): the article as described above.
- **Guide** (left): a short summary, the main points in order, and the main people (when the article has any), written in your target language by the AI model when you open the tab. Click a main point to see its paragraph in the Text tab; **↻** makes them again. Below them, ask questions about the article: answers come from the article (the model says when it does not cover something), and numbers like **[12]** link to the paragraph they refer to. Each article or chapter keeps its own conversation while the panel is open. Both need an AI API key, even for a page that is not translated.

## Choosing the sections to translate

If the extension picks the wrong part of a page, or misses a part, pick the sections yourself (the same idea as Stylebot):

1. Click **Sections** on the bar, or **Pick sections to translate** in the popup.
2. Move the mouse over the page: the section under it is outlined in blue, with its CSS selector. Press **Up arrow** to take the enclosing section instead, **Down arrow** to go back.
3. Click to add it. Choose **Click to exclude** first to leave a section out instead. Clicking a section that is already in the list takes it out again.
4. Choose whether the choice is for **this site** or **this page only**. **Keep automatic article** translates what the extension found by itself as well as your sections.
5. Press **Done** or **Esc**.

While picking, the sections being translated have a green outline (or dashed teal for the one found automatically) and excluded ones a red one. Changes apply right away.

The choices are saved as **site rules**, which you can see and edit on the Settings page (the popup's **Site rules** link opens the one for the current site). A rule has a site or page pattern, the sections to translate and the sections to leave out, each as CSS selectors, one per line:
- `example.com`: the whole site; `*.example.com`: its subdomains; `example.com/blog/*`: the pages under /blog; `example.com/about`: one page. The most specific matching rule is used.
- Sections to translate replace the automatically found article, unless "Also translate the automatically found article" is ticked. If none of them is on a page, the automatic article is used there.
- Navigation, footers and link lists are only filtered out of the automatic article; sections you pick are translated as they are, apart from what you exclude.

## How it works

1. **Finding the article.** A site rule, if one matches, says which sections to use. Otherwise: on O'Reilly the chapter body is `#sbo-rt-content` (or `div.chapter`). On WeRead, the chapter text is kept encrypted and drawn on a canvas. To lay a chapter out, WeRead puts the decrypted HTML in a hidden `#preRenderContent` element for a moment; `weread-capture.js` watches for it from page start and keeps a copy. WeRead also lays out the next chapter ahead of time, so the open chapter is the copy with the chapter title from the window title (`Book - Chapter - Author - 微信读书`) as a heading, or failing that, in its text (titles like `二` turn up in the text of other chapters). Its text (without styles, images or attributes) is laid out off screen and used as the article; it shows in the side panel. To mark the page, `weread-canvas.js` wraps the canvas `fillText` and `clearRect` calls (WeRead draws one character per call, and clears a canvas before each page) and reports every character's position; the block being read is found among them by its text and covered with a yellow box per line. The same positions place a **▶** beside the first character of each block that starts on the pages (only blocks in the run that `shownRange` finds there, so a short block's text inside another one gets no button). When it is on neither page, the extension clicks WeRead's own next or previous page button. A page drawn that the extension did not turn to is the reader's turn: following is held (`followHeld`) until the block shows on pages turned to later, or a new block being read shows on the pages, or reading restarts. At the end of a chapter, the next one is looked up in WeRead's table of contents (`.readerCatalog_list_item`, from the `_selected` item, since titles repeat across volumes; passing over items that are headings of the chapter just read, like `卷一` and `一`; stopping on a `_disabled` one); its text is the copy WeRead laid out ahead of time (or, if there is none yet, the page is turned so WeRead lays it out), and reading starts on it before WeRead's window title catches up. If reading stops before the window title changes, the open chapter is the window's again. A WeRead chapter is known by a hash of its text, not by the address. A block that runs on over the page turns the page partway through: the share of its characters on this page, applied to the length of its audio (from the clip, or from the MP3 size at 48 kbit/s when the side panel plays it), with pauses not counted. On other sites the extension scores page elements the way browser reader modes do: each paragraph's text counts for its parent and, half, for its grandparent, and the best one wins. An enclosing `<article>` or `<main>` that adds little else is used instead, so the headline comes along. Navigation, footers, forms and hidden elements inside it are left out, and so are short lists that are only links ("related stories"). A page with less than about 300 characters of paragraph text has no article.
2. **Blocks.** Each heading, paragraph, list item, definition, caption and table cell is one block. Code listings, numbers-only blocks and text other translators added are skipped. Inline code (like `role`) stays in the text: the AI copies it unchanged, the translation shows it as code, and the voice reads it. A block that is only code, like a definition term `system`, is read as it is and gets no translation. A list item's nested list counts as its own blocks.
3. **Language check.** Before translating, a sample of the article's text (up to 4000 characters) goes to Chrome's built-in language detector. If it is the target language, nothing is translated or shown, and the original text is read aloud with the target language's voice. Simplified and Traditional Chinese count as different languages. If there is too little text to tell (under 100 characters), or the detector is unsure, the page is translated as before, and checked again when more text appears.
4. **Translation.** Blocks are sent in batches of up to 20 (about 3000 characters), with the page title, first heading and the neighboring blocks as context, 3 batches at a time. Batches start at the paragraph on screen, then cover the rest. If the model's reply doesn't line up with the blocks, the batch is split and retried.
5. **Display.** Each translation is added inside its block, under the original text and before any nested list. Sites that redraw the article (O'Reilly does) get the translations back within a second without new requests.
6. **Reading aloud.** Each block's translation (or its original text, for a page already in the target language) is sent to Azure Speech, two blocks ahead of the one playing, and played with Web Audio, so the page's media rules don't get in the way. Reading stops at the end of the article.
7. **Cache.** Translations for the last 30 pages (per language and model) are saved, so opening a page again costs nothing.

## Settings

| Setting | Default | Notes |
|---|---|---|
| AI service, base URL, key, model | Anthropic, `claude-sonnet-5-5` | Anthropic or any OpenAI-compatible service |
| Translate into (also in popup) | Simplified Chinese | 17 languages, each with a default Azure voice. Changing it retranslates the open chapter |
| Translate automatically | off | Translate as soon as the bar finds an article, without pressing Translate. On other sites this applies where the extension runs: sites with "Always run" on, or after the popup started it |
| Azure region / key | `eastus` / empty | Leave "Custom endpoint" empty. The portal's `https://<region>.api.cognitive.microsoft.com/` endpoint is converted automatically |
| Voice | Language default | Saved per language |
| Reading speed (also in popup) | 1.0x | 0.5x to 2.0x |
| Scroll to follow the voice | on | Keeps the paragraph being read in view |
| Site rules | none | Sections to translate or leave out per site or page, see above |

## Files

| File | Role |
|---|---|
| `manifest.json` | MV3 manifest. The page script runs by itself only on `learning.oreilly.com` and `weread.qq.com`; elsewhere it is injected from the popup or shortcut (`activeTab`), or registered for sites with "Always run" on |
| `reader.js` | Page script: finds the article (or the sections a site rule names) and its blocks, translation queue, display, reading aloud, on-page bar, section picker |
| `weread-capture.js` | Runs on WeRead from page start and keeps the chapter HTML WeRead briefly decrypts, and the character positions from `weread-canvas.js`, for `reader.js` |
| `weread-canvas.js` | Runs in WeRead's own JavaScript world and records where each character is drawn on the page canvases |
| `reader.css` | Translation, highlight and bar styles, the off-screen WeRead text, and the marks and **▶** buttons over WeRead pages |
| `sidepanel.*` | Side panel: connects to the active tab's page script, shows its blocks, translations and reading state (Text tab), the main points, people and questions about the article (Guide tab), and plays the sound of reading started there |
| `background.js` | Service worker: AI calls (translation with retries and batch splitting; the Guide's main points and answers, with the article as a cached system prompt), language detection, Azure Speech synthesis and voice list |
| `shared.js` | Languages and default voices, AI presets, default settings, site rule matching, page script injection |
| `popup.*`, `options.*`, `ui.css` | Toolbar popup and settings page |
| `icons/` | `icon.svg` and the PNG sizes made from it |

## Limits

- Finding the article is a guess on sites other than O'Reilly. Pages built from `<div>`s with no `<p>` paragraphs, or with several equally long text areas, may pick the wrong part or none; use the section picker there.
- Text written straight into a `<div>` (not in a paragraph, heading, list or table cell) is not picked up, even inside a picked section.
- Links and emphasis are kept in the original but not in the translation, which is plain text apart from inline code.
- Code listings are never translated or read.
- Reading stops at the end of the article; it does not move on to the next page.
- On WeRead, reading stops before a locked chapter (not bought, or not signed in). A very short paragraph (a date, say) whose text also appears earlier on the same pages may be marked, or get its **▶**, in the wrong place. Tested in two-page mode; scroll mode may lay chapters out differently. If the side panel stays empty on WeRead, WeRead has changed how it lays out chapters, and `weread-capture.js` needs updating.
- The language check is per page, not per paragraph: a Chinese page with a few English quotes counts as Chinese.
- O'Reilly changes its reader from time to time. If the bar doesn't appear there, the chapter body selector in `reader.js` (`SITE_ROOTS`) needs updating.
- Chrome's own pages and the Chrome Web Store can't be used.
- Keys are stored in this browser's extension storage, unencrypted.
