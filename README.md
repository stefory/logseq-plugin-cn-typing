# logseq-plugin-cn-typing

> **CN Typing Helper** — type Logseq syntax directly while your Chinese IME stays on.
>
> [中文说明](./README.zh-CN.md) · [Design & maintenance notes (Chinese)](./PROJECT.md)

When a Chinese IME is active, pressing `[` produces `【` (and often auto-pairs to `】`), so typing `[[` gives `【【】】` instead of `[[]]`. Some IMEs — Doubao for one — have no setting to stop this. This plugin rewrites Chinese punctuation into Logseq syntax as you type, **and makes page / block search pop up at the same moment it does in English mode**.

Zero dependencies, zero build: static files only — edit `index.js` and reload the plugin.

![Chinese mode (Doubao IME): type `[[` → `[[]]` and page search pops up; type 测试 → `[[测试]]`](./assets/demo.gif)

*7-second clip. [Full 52-second recording (block refs, wrapping, …)](./assets/demo-full.gif) — 432 KB.*

## Features

### 1. Chinese punctuation → Logseq syntax

| Type (IME in Chinese mode) | You get | Use |
| --- | --- | --- |
| `【【` | `[[]]` (cursor inside, page search opens) | Page reference |
| `（（` | `((` → Logseq completes `(())` (block search opens) | Block reference |
| `：：` | `::` | Property |
| `···` | ` ``` ``` ` (cursor inside) | Code block |
| `～～` | `~~~~` (cursor inside) | Strikethrough |
| `》》` / `〉》` / `》〉` | `>` | Quote |
| `《《` / `《〈` / `〈《` / `〈〈` (with or without `》`/`〉`) | `<` | Angle bracket that HTML won't swallow |
| `「「` / `「『` (+ `」`) | `{{}}` (cursor inside) | Query / macro |
| `【` + Space | `[]` (cursor inside) | Plain brackets |

### 2. IME behavior fixes

- **Auto-pair**: typing `（` inserts `（）` with the cursor inside.
- **Skip duplicate closing bracket**: typing `）` / `】` when the next character is already the same moves the cursor instead of inserting it again.
- **Backspace deletes a pair**: `（|）` / `【|】` → both characters removed.
- **Space between `（` and `）`** → `()`.

### 3. Wrap selection

Select text, then type a pair character to wrap it. Type the same character a second time to upgrade:

- `【` → `【text】` → `[[text]]` (page search opens, matching pages are listed)
- `（` → `（text）` → `((text))`
- `「` / `『` → `「text」` → `{{text}}`
- Also `"`, `'`, `(`, `[`, `$`, `¥` / `￥` (→ `$$`), `·` (→ backticks), `～` (→ `~~`), `《`, `«`.

## Compatibility

| | |
| --- | --- |
| Logseq | Desktop, **file-based graph** (textarea editor). Tested on 0.10.15. The DB version is **not** supported yet. |
| IMEs | Doubao (Windows, primary target), WeChat Keyboard, Microsoft Pinyin. Other Chinese IMEs should work by design — the plugin matches text state, not IME event details — but are untested. |

## Install

### Load unpacked (from source)

1. Logseq → Settings → Advanced → enable **Developer mode**
2. Plugins → `···` (top-right) → **Load unpacked plugin**
3. Pick this folder (the one containing `package.json`)
4. Open DevTools (`Ctrl+Shift+I`) — you should see `#cn-ime loaded`. If the editor container can't be found, a warning toast says so instead of failing silently.

Marketplace listing is planned; this section will be updated when it is published.

## How it works (in brief)

- Instead of parsing IME events, the plugin matches the **text state** right after each `input` / `compositionend`: `b` = text before the cursor, `a` = text after it, `r` = replacement. So it works no matter how the IME commits — one character at a time, `【】` as a pair, or `【【】】` all at once.
- In Chinese mode Logseq receives `keyup` with `key === "Process"` and skips its native bracket shortcuts. After rewriting the text, the plugin **synthesizes a `keyup`** so Logseq's own branches run: one `Shift` inside `[[]]` opens page search; two `(` turn `((` into `(())` and open block search.

## Known limitations

- File-version editor only (`.block-editor` textarea); will break if Logseq moves fully to the DB / CodeMirror editor.
- Search popups rely on Logseq's internal `keyup` handling; if a future version changes it, text still converts but search may need a Space press.
- Conversion rules are hardcoded (intentional — no custom-rule UI, no eval).
- Write-back is async and the textarea is briefly read-only during the round-trip; characters typed within that tiny window are dropped.

## Docs

- [README.zh-CN.md](./README.zh-CN.md) — 中文说明
- [PROJECT.md](./PROJECT.md) — design, rule engine, maintenance guide, risks (Chinese)
- [TESTPLAN.md](./TESTPLAN.md) — manual test plan (Chinese)

## Relation to logseq-plugin-smart-typing

The original `logseq-plugin-smart-typing` repository is gone (404). This project is a from-scratch rewrite of its core idea (Chinese punctuation conversion + IME fixes + wrap selection) with a smaller maintenance surface — no custom rule slots, no eval — plus the missing `【【 → [[]]` rule, multi-character IME commit support, and the search-trigger fixes.

## License

MIT — see [LICENSE](./LICENSE).
