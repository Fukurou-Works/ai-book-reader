# Summary Holds Translation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** While the side panel shows the Summary tab, start no new translation batches.

**Architecture:** The panel reports its tab over the existing port; the page script and the book engine gate `pump()` on it, except while reading aloud.

**Tech Stack:** Plain Chrome MV3 extension JavaScript, no build, no test runner.

**Spec:** `docs/superpowers/specs/2026-11-19-summary-holds-translation-design.md`

## Global Constraints

- Message shape: `{ type: 'tab', tab: 'text' | 'guide' }`.
- Held only while every connected panel shows `'guide'`; never while reading aloud.
- Status while held and not all translated: `Translated N of M - paused while Summary shows`.

## Review Focus

- Panel closed mid-hold: translation must resume (page script drops the port's tab on disconnect).
- Play pressed on the Summary tab: reading must still get translations (`ensureTranslated` calls `pump()`).
- Panel switches tabs to a PDF/EPUB tab: the book engine gets the tab message on connect.

No automated tests exist in this repo; each task is verified with `node --check` and a manual browser check.

---

### Task 1: Panel reports its tab

**Files:** Modify `sidepanel.js` (`connect`, `showTab`)

- [ ] After wiring a new port in `connect`, post `{ type: 'tab', tab }`.
- [ ] In `showTab`, `send('tab', { tab: name })`.
- [ ] `node --check sidepanel.js` → no output.

### Task 2: Page script holds translation

**Files:** Modify `reader.js` (`pump`, side-panel `onConnect`, `statusText`)

- [ ] `sideTabs: Map<port, tab>`; `held()` true when non-empty and every value is `'guide'`.
- [ ] `pump()` returns early when `held() && !reading`.
- [ ] On `'tab'`: set, `pump()`, `update()`. On disconnect: delete, `pump()`.
- [ ] Status wording per Global Constraints.
- [ ] `node --check reader.js` → no output.

### Task 3: Book engine holds translation

**Files:** Modify `sidepanel-book.js` (`createEngine`: `pump`, `receive`, `statusText`)

- [ ] `panelTab = 'text'`; `pump()` returns early when `panelTab === 'guide' && !reading`.
- [ ] On `'tab'`: set, `pump()`, `update()`.
- [ ] Same status wording.
- [ ] `node --check sidepanel-book.js` → no output.

### Task 4: Manual check and commit

- [ ] Reload the unpacked extension; on an article with auto-translate on, open the panel on Summary: translation count stops growing, summary appears. Switch to Text: translation resumes. Press play on Summary: reading works.
- [ ] Commit `feat(sidepanel): hold translation while the summary tab shows`.
