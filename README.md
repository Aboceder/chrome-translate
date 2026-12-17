# Chrome Translate

English | [简体中文](./README.zh-CN.md)

A minimal Manifest V3 Chrome extension for translating text in place. Hover over text and press `Option` (macOS) or `Alt` to insert a translation underneath it, or type three spaces in an input field to translate its contents to English. Five free public translation endpoints are tried in order, with automatic fallback when one fails.

## Features

- **Hover translate**: move the mouse over a paragraph and press `Option`/`Alt`; the translation is inserted right under the original text. Press `Option`/`Alt` again on the same text to collapse it.
- **Cycle provider**: press `Option`/`Alt + Shift` on a translated block to retranslate with the next provider.
- **Double-tap cancellation**: pressing `Option`/`Alt` twice within 300 ms cancels the first request and leaves the page unchanged, so double-tap shortcuts still work.
- **Input field translation**: type three consecutive spaces (half-width or full-width) in a text field and its contents are translated to English in place. Works with Chinese input methods, `<textarea>`, text-like `<input>`, and `contenteditable` elements.
- **Provider selection**: pick a preferred provider in the popup; the choice is saved immediately and used first for new translations.
- **Automatic fallback**: if the preferred provider is rate-limited or fails, the next provider is tried in order; failing providers are cooled down for 60 seconds.
- **Long text support**: text is split at line boundaries and, when a single line exceeds a provider's limit, at punctuation or spaces, then reassembled with separators preserved.
- **Result cache**: the same text and direction are requested only once; results are cached in a capped LRU cache.
- **8-second timeout**: hanging requests are truly aborted with `AbortController` rather than left pending.
- **Error feedback**: failures are reported in a small shadow-DOM toast at the bottom of the page.

## Usage

| Gesture | Where | Action |
| --- | --- | --- |
| `Option` / `Alt` (tap) | Hovering over text | Translate the block under the pointer and insert the result below it; tap again to collapse |
| `Option` / `Alt + Shift` | Hovering over text | Retranslate with the next provider |
| `Option` / `Alt` twice within 300 ms | Hovering over text | Cancel the pending translation |
| Type three spaces | Inside a text field | Translate the field's contents to English |
| Extension toolbar icon | Any tab | Open the popup to choose the preferred provider |

Holding `Option`/`Alt` while clicking or scrolling, or pressing it together with `Cmd`/`Ctrl`, does not trigger translation, so those combinations remain available to websites.

## Providers

| Provider | Endpoint | Chunk size | Notes |
| --- | --- | --- | --- |
| Google | `translate.googleapis.com` | 1200 chars | Default first choice in Auto mode |
| Microsoft | `edge.microsoft.com/translate/translatetext` | 8000 chars | Supports long text and preserves line breaks |
| Youdao | `aidemo.youdao.com/trans` | 800 chars | Free quota is tight |
| Google Backup | `clients5.google.com` | 1200 chars | Alternate Google host |
| MyMemory | `api.mymemory.translated.net` | 450 chars | Lower quality, good fallback |

Provider order rules, strongest first:

1. A provider chosen in the popup starts the attempt order (cycling starts from the next one).
2. In Auto mode, providers that have recently succeeded are tried first.
3. Providers still in their 60-second cooldown are moved to the end.

## Installation

No build step or dependencies are required.

1. Open `chrome://extensions/` in Chrome.
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked**.
4. Select this project directory.
5. Open any page and hover over text to test.

## Permissions

| Permission | Purpose |
| --- | --- |
| `storage` | Save the preferred provider and the provider cooldown state |
| `host_permissions` | Network requests to the five translation endpoints listed above |

## Project structure

```
manifest.json    Extension manifest (MV3)
background.js    Service worker: provider list, fallback chain, cooldown, LRU cache, chunking, endpoints
content.js       Content script: hover gesture handling, translation insertion, input field translation
popup.html       Popup markup: provider selector
popup.js         Popup logic: fetch provider list, persist selection
popup.css        Popup styles
icons/icon128.png  Extension icon
```

Implementation details:

- The popup reads the provider list from the service worker, so adding an endpoint only requires editing `background.js`.
- Provider cooldown is persisted in `chrome.storage.session` so it survives service-worker restarts; the translation cache itself is in memory.
- The hover translation limit is 4000 characters per block; longer blocks are truncated with a note showing the original length.
- The cache is capped at 300 entries and 400,000 characters (LRU eviction).
- Injected UI (translation host, loading dots, toast) lives in shadow DOM, isolated from page styles.

## Notes

- All providers use unofficial free public endpoints without API keys; they may change, rate-limit, or become unavailable at any time.
- The extension sends the text you hover over or translate from an input field to the selected third-party endpoint; nothing else is sent, and no analytics or accounts are involved.
- Target directions are Simplified Chinese and English only.

## License

[MIT](./LICENSE)
