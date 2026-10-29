# AI Book Reader

A Chrome extension that finds the main article on a web page (or the open chapter of an O'Reilly book on `learning.oreilly.com`), translates it with an AI model (Claude by default), shows each translation under its original paragraph, and reads the translation aloud with an Azure Speech voice.

## What you need

- An AI API key: Anthropic (default model `claude-sonnet-5-5`), or any OpenAI-compatible service.
- An Azure Speech resource: its key and region, from the resource's "Keys and Endpoint" page in the Azure portal.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick this folder.
3. Open the extension's **Settings**, fill in the AI key and the Azure region and key, then click **Save**. Chrome asks for access to those two services; allow it.
4. Optional: click **Load voices** to choose a different voice, and **Play sample** to hear it.
5. Reload any O'Reilly tabs that were already open (other sites need no reload).

## Use

**O'Reilly books:** open a chapter. A small bar appears in the bottom-right corner.

**Other sites:** open an article and click **Translate this page** or **Read aloud** in the extension popup (or press **Alt+Shift+R**). The bar then appears on the page. To have the bar on every page of a site without the popup, tick **Always run on <site>** in the popup; Chrome asks for access to that site. Untick it to undo.

On the bar:
- **Translate** shows the translation under every heading, paragraph, list item, caption and table cell of the article, on a light teal panel so it stands apart from the original. **Hide translation** removes it. Translation stays on when you move to the next chapter or page within the site.
- **▶** reads the translation aloud, starting from the first paragraph on screen. The original being read turns yellow, and the page scrolls so the whole paragraph and its translation stay clear of the site's header and footer bars. **❚❚** pauses, **■** stops.
- Hover over any translation and click its **▶** to start reading from there.
- **Sections** opens the section picker (see below).

The extension popup has the same buttons, plus the language and the reading speed.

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

1. **Finding the article.** A site rule, if one matches, says which sections to use. Otherwise: on O'Reilly the chapter body is `#sbo-rt-content` (or `div.chapter`). On other sites the extension scores page elements the way browser reader modes do: each paragraph's text counts for its parent and, half, for its grandparent, and the best one wins. An enclosing `<article>` or `<main>` that adds little else is used instead, so the headline comes along. Navigation, footers, forms and hidden elements inside it are left out, and so are short lists that are only links ("related stories"). A page with less than about 300 characters of paragraph text has no article.
2. **Blocks.** Each heading, paragraph, list item, definition, caption and table cell is one block. Code listings, numbers-only blocks and text other translators added are skipped. Inline code (like `role`) stays in the text: the AI copies it unchanged, the translation shows it as code, and the voice reads it. A block that is only code, like a definition term `system`, is read as it is and gets no translation. A list item's nested list counts as its own blocks.
3. **Translation.** Blocks are sent in batches of up to 20 (about 3000 characters), with the page title, first heading and the neighboring blocks as context, 3 batches at a time. Batches start at the paragraph on screen, then cover the rest. If the model's reply doesn't line up with the blocks, the batch is split and retried.
4. **Display.** Each translation is added inside its block, under the original text and before any nested list. Sites that redraw the article (O'Reilly does) get the translations back within a second without new requests.
5. **Reading aloud.** Each block's translation is sent to Azure Speech, two blocks ahead of the one playing, and played with Web Audio, so the page's media rules don't get in the way. Reading stops at the end of the article.
6. **Cache.** Translations for the last 30 pages (per language and model) are saved, so opening a page again costs nothing.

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
| `manifest.json` | MV3 manifest. The page script runs by itself only on `learning.oreilly.com`; elsewhere it is injected from the popup or shortcut (`activeTab`), or registered for sites with "Always run" on |
| `reader.js` | Page script: finds the article (or the sections a site rule names) and its blocks, translation queue, display, reading aloud, on-page bar, section picker |
| `reader.css` | Translation, highlight and bar styles |
| `background.js` | Service worker: AI calls (with retries and batch splitting), Azure Speech synthesis and voice list |
| `shared.js` | Languages and default voices, AI presets, default settings, site rule matching, page script injection |
| `popup.*`, `options.*`, `ui.css` | Toolbar popup and settings page |
| `icons/` | `icon.svg` and the PNG sizes made from it |

## Limits

- Finding the article is a guess on sites other than O'Reilly. Pages built from `<div>`s with no `<p>` paragraphs, or with several equally long text areas, may pick the wrong part or none; use the section picker there.
- Text written straight into a `<div>` (not in a paragraph, heading, list or table cell) is not picked up, even inside a picked section.
- Links and emphasis are kept in the original but not in the translation, which is plain text apart from inline code.
- Code listings are never translated or read.
- Reading stops at the end of the article; it does not move on to the next page.
- O'Reilly changes its reader from time to time. If the bar doesn't appear there, the chapter body selector in `reader.js` (`SITE_ROOTS`) needs updating.
- Chrome's own pages and the Chrome Web Store can't be used.
- Keys are stored in this browser's extension storage, unencrypted.
