# AI Book Reader

A Chrome extension that finds the main article on a web page (or the open chapter of a book on `learning.oreilly.com` or `weread.qq.com`, or a PDF or EPUB), translates it with an AI model (Claude by default), shows each translation under its original paragraph, and reads the translation aloud with an Azure Speech voice. A page that is already in the target language is not translated: it is read aloud as it is.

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

**PDFs:** open the PDF in Chrome, click the AI Book Reader toolbar button, then **Read this PDF in the side panel**. The first time for each site, Chrome asks to let AI Book Reader read data on that site: the extension needs it to download the PDF (Chrome's PDF viewer doesn't let extensions read the file it shows). The side panel then shows the PDF's text one section at a time, see [PDFs and EPUBs in the side panel](#pdfs-and-epubs-in-the-side-panel). Once a site is allowed, opening the side panel on its PDFs is enough.

**EPUBs:** open the book in the site's EPUB reader (like Bibi, on sites such as pdfbooksworld.com), click the AI Book Reader toolbar button, then **Read this EPUB in the side panel**. As for PDFs, Chrome asks once for the site where the EPUB file is. The side panel then shows the book's text chapter by chapter. Once the site is allowed, a reader page whose address names the EPUB (like `?book=name.epub`) opens in the side panel by itself.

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

**Side panel** on the bar, or **Open side panel** in the popup, opens Chrome's side panel next to the page. It shows the article (or WeRead chapter) as the extension found it: every block with its translation under it, the block being read highlighted and kept in view. Hover a block and click its **▶** to read from there; the panel also has play/pause, stop and Translate, **A−** / **A+** to change the text size in both tabs (kept for next time), and a font list. The list has fonts often used for Chinese text (思源宋体, 思源黑体, 微软雅黑, 宋体, 楷体, 仿宋, 霞鹜文楷, 仓耳今楷04 and 05); those not installed on this computer are marked "(not installed)" and can't be chosen. 仓耳今楷 comes in five weights, W01 (the thinnest) to W05 (the boldest), each its own file; the list shows each weight that is installed. **Other font...** opens the settings, where any installed font can be named. A font must be installed on the computer: a font that a site like WeRead downloads for its own pages is not. It follows the tab you are on. Reading started from the side panel plays its sound there (Chrome only lets a page play sound after a click in that page), so closing the panel stops it.

The side panel has two tabs:

- **Text** (right): the article as described above.
- **Guide** (left): a short summary, the main points in order, and the main people (when the article has any), written in your target language by the AI model when you open the tab. Click a main point to see its paragraph in the Text tab; **↻** makes them again. Below them, ask questions about the article: answers come from the article (the model says when it does not cover something), and numbers like **[12]** link to the paragraph they refer to. Each article or chapter keeps its own conversation while the panel is open. Both need an AI API key, even for a page that is not translated.

## PDFs and EPUBs in the side panel

Chrome shows a PDF in its own viewer, which extensions can't change, and an EPUB only in a site's reader page, which draws it its own way, so both are read in the side panel only. The extension downloads the file. For a PDF it takes the text with [PDF.js](https://mozilla.github.io/pdf.js/) and rebuilds the paragraphs and headings from where the text sits on each page; an EPUB is already made of chapters in HTML, whose paragraphs and headings are taken as they are.

- **Permission.** If Chrome didn't ask for the site yet (the side panel was opened another way), the panel shows **Allow access to <site>**: click it.
- **Sections.** The list under the buttons has the PDF's bookmarks or the EPUB's table of contents (two levels), so a book is read chapter by chapter; **‹** and **›** go to the previous and next one. A PDF without bookmarks is split into 10-page sections. An EPUB whose contents don't divide the book (like one made from a plain text file) is cut at its chapter titles, including titles like 第一回 or Chapter 1 that the book doesn't mark as headings. The panel opens at the first section with real text in it (past the cover and title pages).
- **Translate**, **▶**, **❚❚**, **■**, the **▶** beside each paragraph, text size and the Guide tab work as for web pages. **▶** at the top starts from the first paragraph showing in the panel.
- **Reading on.** At the end of a section, reading goes on into the next one, passing over sections without text, until the end of the book.
- **Your place.** The section and paragraph you read or scrolled to last are remembered for the last 50 PDFs and EPUBs, so the book opens there next time. Translations are saved like web pages' (the last 30 sections and pages together).
- **Shortcut.** **Alt+Shift+R** starts and pauses reading in the side panel too, once you have clicked something in the panel (Chrome lets the panel play sound only after a click in it).
- **The whole translation as a text file.** **⤓ TXT** on the chapter bar saves the book's translation as a `.txt` file (UTF-8): the title, then each paragraph's translation, with a blank line between paragraphs and two between sections. It first reads the book's text and says how much of it is not translated yet; translating starts only when you click **Translate and download**, because a whole book is many requests to your AI key and takes a while. Keep the side panel open (it goes on while you look at other tabs). **Stop** keeps what is done: **Resume** goes on from there, and **Download so far** saves a file in which the paragraphs not translated yet are in the original language. If a request fails, it stops the same way. Sections already in the target language go into the file as they are. The translations are kept for the last 5 books, so reading the book afterwards, or clicking **⤓ TXT** again, costs nothing. Changing the target language or the AI model stops it.
- **Sites that give the file only to their own pages** (they answer the extension's download with "forbidden"): the reader page downloads it instead and hands it to the side panel.
- **PDF files on your computer** (`file:///...`): turn on **Allow access to file URLs** for AI Book Reader in `chrome://extensions`, or click **Choose the PDF file** in the side panel and pick the same file.
- **Left out of PDFs:** running heads and page numbers (lines that repeat at the top or bottom of many pages), footnotes at the bottom of a page, footnote numbers in the text, small labels in figures, and turned text (like a stamp up the margin).
- **Left out of EPUBs:** pictures, code listings, formulas, page numbers, footnote numbers in the text (a number linking to its note, or a bracketed number like [12]), lines of dashes, and ruby readings (furigana). A big first letter drawn as a picture is put back from its alt text.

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
   **Names** (people, places, organizations) are written the same way all through a book: a WeRead or O'Reilly book, a PDF or EPUB, or else the page. Each batch's reply also lists the names in it and how it translated them, and the first translation of a name is kept for the book (per target language, for the last 50 books). Later batches are given the known names that occur in their text and told to write them so. If a batch still writes a known name differently (two batches running at the same time can meet a new name together), the book's form is put in its place. The Guide's summary, people and answers are given the same names.
5. **Display.** Each translation is added inside its block, under the original text and before any nested list. Sites that redraw the article (O'Reilly does) get the translations back within a second without new requests.
6. **Reading aloud.** Each block's translation (or its original text, for a page already in the target language) is sent to Azure Speech, two blocks ahead of the one playing, and played with Web Audio, so the page's media rules don't get in the way. Reading stops at the end of the article.
7. **Cache.** Translations for the last 30 pages (per language and model) are saved, so opening a page again costs nothing. (Translations saved before names were kept the same are not used: those pages are translated again.) A book translated for its text file keeps its own copy, section by section, for the last 5 books (`bookIndex`, `book3:` keys); a book's translation can be several MB, so the extension asks for `unlimitedStorage`.
8. **PDFs.** `sidepanel-book.js` downloads the PDF (the side panel needs the site's permission, asked for by the popup or the panel's **Allow access** button, unless the site allows any page to fetch the file), and opens it with PDF.js. The outline's entries (two levels deep, by page and position on the page, an inner entry winning over an outer one at the same place) become the sections. `pdf-text.js` turns a section's pages into blocks: the text runs PDF.js gives are joined into lines by their baselines; small raised numbers and symbols (footnote marks) are dropped; the body font size is the size most text is in; lines that top or end at least 30% of the pages around (digits ignored) and lone page numbers are dropped, and so is smaller text below the last line of body text (footnotes). A new paragraph starts at a heading (text over 1.2 times the body size), after a gap over 1.4 lines, at a line indented from where at least two other lines of its column start, and where an indented passage ends. At a page or column break only an indent, or a short line ending a sentence before it, starts one. A hyphen at a line end is kept (it can't be told from a hyphenated word), Chinese and Japanese lines join without a space, and paragraphs over 1500 characters are split between sentences. Translation, reading and the cache then work as for web pages, in the side panel itself; the sound plays there.
9. **EPUBs.** The popup (or the side panel, on a reader page whose address names an `.epub` file and whose site is allowed) finds the book's file: Bibi keeps it in `B.Path`, and other readers download it, which the page's resource list shows. `sidepanel-book.js` downloads the file (through the page when the site refuses the extension), and `epub.js` opens the zip (with the browser's own inflate, no library), reads the package file for the reading order, and takes the sections from the EPUB 3 nav page or the EPUB 2 NCX file, two levels deep, each running to the next entry; pages before the first entry are "Beginning". Each page's text becomes blocks: a heading, paragraph, list item or table cell is a block, and text between blocks is one too. A paragraph that holds several (a book made from plain text, with each paragraph on a new line indented with ideographic spaces) is split there, short lines like 第三回 inside one become headings, and paragraphs over 1500 characters are split between sentences as for PDFs. A section over 100,000 characters is cut before each heading of the highest rank found at least twice in it; a title that is only a number (第三回) takes the next line as its name. A copy-protected (DRM) EPUB is refused. The file's type comes from its first bytes, not its address.
10. **Text file.** `createExport` in `sidepanel-book.js` reads every section's blocks, checks each section's language as the panel does, and counts what neither the saved translations nor the open section have. After the go-ahead it makes the same batches the panel makes, in book order (so the book's names are set where they first come), 3 at a time, and saves each section's translations every few seconds. The open section and the job share translations both ways. The file is made in the panel and saved with a download link, so it needs no `downloads` permission; it starts with a byte order mark, which phone and Windows reading apps use to tell UTF-8 from GBK.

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
| Side panel font (also in the side panel) | Default | A listed font (仓耳今楷 by weight, W01 the thinnest to W05 the boldest), or "Other" with the font's name as Windows or macOS lists it (like `仓耳今楷04 W03`). Only the article text and the Guide tab change; the buttons keep the system font. A preview shows the font, and the page says when it isn't installed |

## Files

| File | Role |
|---|---|
| `manifest.json` | MV3 manifest. The page script runs by itself only on `learning.oreilly.com` and `weread.qq.com`; elsewhere it is injected from the popup or shortcut (`activeTab`), or registered for sites with "Always run" on |
| `reader.js` | Page script: finds the article (or the sections a site rule names) and its blocks, translation queue, display, reading aloud, on-page bar, section picker |
| `weread-capture.js` | Runs on WeRead from page start and keeps the chapter HTML WeRead briefly decrypts, and the character positions from `weread-canvas.js`, for `reader.js` |
| `weread-canvas.js` | Runs in WeRead's own JavaScript world and records where each character is drawn on the page canvases |
| `reader.css` | Translation, highlight and bar styles, the off-screen WeRead text, and the marks and **▶** buttons over WeRead pages |
| `sidepanel.*` | Side panel: connects to the active tab's page script (or, for a PDF or EPUB, to `sidepanel-book.js`), shows its blocks, translations and reading state (Text tab), the main points, people and questions about the article (Guide tab), the book's sections, and plays the sound of reading started there |
| `sidepanel-book.js` | PDFs and EPUBs: download (with the site permission, through the reader page, or a chosen file), translation queue, reading aloud and going on into the next section, saved place, and the whole book's translation as a text file, all in the side panel |
| `epub.js` | EPUBs: unzips the file, and takes the sections from the table of contents and the paragraphs and headings from the pages |
| `pdf-text.js` | PDFs: sections from the outline, and paragraphs and headings from the text on the pages. Its splitting of long paragraphs is used for EPUBs too |
| `lib/pdfjs/` | [PDF.js](https://github.com/mozilla/pdf.js) 6.4.299 (Apache 2.0): `pdf.min.mjs`, its worker, and the character maps for Chinese, Japanese and Korean PDFs. Copied from the `pdfjs-dist` package; update by copying the same files from a newer one |
| `background.js` | Service worker: AI calls (translation with retries and batch splitting; the Guide's main points and answers, with the article as a cached system prompt), language detection, Azure Speech synthesis and voice list |
| `shared.js` | Languages and default voices, AI presets, default settings, site rule matching, page script injection, PDF addresses, finding a page's EPUB, side panel fonts (and whether one is installed, by comparing text widths drawn with and without it, or for a font loaded by its full name, whether it loads). 仓耳今楷's five weight files share one family name and all claim the normal weight, so by family name Chrome picks the boldest; each weight is loaded by its full name (`local()` in a `FontFace`) instead |
| `popup.*`, `options.*`, `ui.css` | Toolbar popup and settings page |
| `icons/` | `icon.svg` and the PNG sizes made from it |

## Limits

- A name keeps the translation its first batch gave it for the whole book, even an odd one. The model's own consistency within a batch is not checked.
- Finding the article is a guess on sites other than O'Reilly. Pages built from `<div>`s with no `<p>` paragraphs, or with several equally long text areas, may pick the wrong part or none; use the section picker there.
- Text written straight into a `<div>` (not in a paragraph, heading, list or table cell) is not picked up, even inside a picked section.
- Links and emphasis are kept in the original but not in the translation, which is plain text apart from inline code.
- Code listings are never translated or read.
- Reading stops at the end of the article; it does not move on to the next page.
- On WeRead, reading stops before a locked chapter (not bought, or not signed in). A very short paragraph (a date, say) whose text also appears earlier on the same pages may be marked, or get its **▶**, in the wrong place. Tested in two-page mode; scroll mode may lay chapters out differently. If the side panel stays empty on WeRead, WeRead has changed how it lays out chapters, and `weread-capture.js` needs updating.
- The language check is per page, not per paragraph: a Chinese page with a few English quotes counts as Chinese.
- O'Reilly changes its reader from time to time. If the bar doesn't appear there, the chapter body selector in `reader.js` (`SITE_ROOTS`) needs updating.
- Chrome's own pages and the Chrome Web Store can't be used.
- PDFs: a scanned PDF (pictures of pages, no text) has nothing to read; the panel says so for each section without text. Two-column papers mostly read in order, but footnotes in a column, figure text and tables come out where they sit in the PDF, and equations are read as text. A PDF behind a sign-in downloads only if the site accepts the browser's cookies for it. The PDF in Chrome's viewer is not marked or scrolled; only the side panel follows the voice. The side panel finds a PDF by its address ending in `.pdf`; for other PDF addresses, open the popup on the tab first. Password-protected PDFs can't be read.
- EPUBs: only a book shown in a site's reader page can be opened; Chrome downloads an `.epub` link or file instead of showing it, so an EPUB on your computer can't be read yet. Copy-protected (DRM) EPUBs can't be read, and a book that is pictures of pages has nothing to read. A section is one or more pages of the book, so a chapter that the contents start in the middle of a page starts there.
- **⤓ TXT** is for PDFs and EPUBs only: on WeRead and O'Reilly the extension gets the book one chapter at a time, as the site shows it. The file's title line is the book's title in the original language. Closing the side panel stops the translating (Resume, after clicking **⤓ TXT** again, goes on from what was saved).
- Keys are stored in this browser's extension storage, unencrypted.
