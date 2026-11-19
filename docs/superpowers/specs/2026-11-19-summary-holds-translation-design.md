# Summary tab holds translation - design

## Intent

Sometimes the reader only wants the gist. Then the summary should be the only AI request: the article's sentences should not be translated in the background while the Summary tab shows. Goal: less AI usage.

## Today

- The Summary tab makes one AI request: the model reads the original and writes the summary in the target language.
- Translation runs in the page script (`reader.js`) or, for a PDF or EPUB, in the panel's book engine (`sidepanel-book.js`). With auto-translate on it translates the whole article, whatever tab the side panel shows.

## Design

- The side panel tells its page script or book engine which tab it shows: `{ type: 'tab', tab: 'text' | 'guide' }`, once on connect and on every tab switch.
- While every connected side panel shows the Summary tab, no new translation batches start. Batches already in flight finish; translations already made stay on the page.
- Switching back to the Text tab, or closing the panel, lets translation go on from where it stopped.
- With the panel closed, nothing changes: the page follows the auto-translate setting.
- Reading aloud needs translations. Pressing play on the Summary tab translates what's being read (and ahead of it), as today.
- The Summary itself is unchanged: one request, original in, target-language summary out.
- While held, the status line says so: "Translated N of M - paused while Summary shows".

## Approaches

- **Chosen: the Summary tab holds translation.** No setting to remember; the tab you look at decides.
- An on/off "translate" setting: works, but you have to remember to flip it.
- Summary in the original language, then translated: a second request for no gain, against the goal.

## Left to the builder

Names and placement of the hold flag; the exact status wording.
