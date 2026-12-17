import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const INDEX_JS = fs.readFileSync(path.join(__dirname, "index.js"), "utf8")

function createHarness({ onUpdateBlock, onKeyup, withAppContainer = true, mockText = null } = {}) {
  const appListeners = new Map()
  const textareaListeners = new Map()
  const emittedKeyups = []
  const toastMessages = []
  let unloadFn = null
  let readyPromise = null
  let pendingUpdates = []

  class MockKeyboardEvent {
    constructor(type, init = {}) {
      this.type = type
      this.key = init.key ?? ""
      this.code = init.code ?? ""
      this.shiftKey = Boolean(init.shiftKey)
      this.metaKey = Boolean(init.metaKey)
      this.ctrlKey = Boolean(init.ctrlKey)
      this.altKey = Boolean(init.altKey)
      this.isComposing = Boolean(init.isComposing)
      this.repeat = Boolean(init.repeat)
      this.bubbles = Boolean(init.bubbles)
      this.cancelable = Boolean(init.cancelable)
      this.defaultPrevented = false
      this.propagationStopped = false
      this.target = null
    }
    preventDefault() {
      this.defaultPrevented = true
    }
    stopPropagation() {
      this.propagationStopped = true
    }
  }

  const textarea = {
    nodeName: "TEXTAREA",
    id: "edit-block-1-test-uuid-123",
    value: "",
    selectionStart: 0,
    selectionEnd: 0,
    readOnly: false,
    isConnected: true,
    closest(selector) {
      if (selector === ".block-editor") return { className: "block-editor" }
      if (selector === "[blockid]") return { getAttribute: () => "test-uuid-123" }
      return null
    },
    focus() {
      doc.activeElement = textarea
    },
    setSelectionRange(start, end) {
      textarea.selectionStart = start
      textarea.selectionEnd = end
    },
    addEventListener(type, fn) {
      if (!textareaListeners.has(type)) textareaListeners.set(type, [])
      textareaListeners.get(type).push(fn)
    },
    removeEventListener(type, fn) {
      const list = textareaListeners.get(type)
      if (!list) return
      const idx = list.indexOf(fn)
      if (idx >= 0) list.splice(idx, 1)
    },
    dispatchEvent(ev) {
      ev.target = textarea
      if (ev.type === "keyup") {
        emittedKeyups.push(ev)
        if (onKeyup) onKeyup(ev, textarea)
      }
      for (const fn of [...(textareaListeners.get(ev.type) || [])]) {
        fn(ev)
      }
      if (ev.bubbles && !ev.propagationStopped) {
        for (const fn of [...(appListeners.get(ev.type) || [])]) {
          fn(ev)
        }
      }
      return !ev.defaultPrevented
    },
  }

  const app = {
    addEventListener(type, fn) {
      if (!appListeners.has(type)) appListeners.set(type, [])
      appListeners.get(type).push(fn)
    },
    removeEventListener(type, fn) {
      const list = appListeners.get(type)
      if (!list) return
      const idx = list.indexOf(fn)
      if (idx >= 0) list.splice(idx, 1)
    },
  }

  const doc = {
    activeElement: textarea,
    getElementById(id) {
      if (id === "app-container" && withAppContainer) return app
      if (id === "mock-text" && mockText) return mockText
      return null
    },
  }

  const logseq = {
    ready(fn) {
      readyPromise = Promise.resolve().then(() => fn())
      return readyPromise
    },
    beforeunload(fn) {
      unloadFn = fn
    },
    Editor: {
      async updateBlock(uuid, newContent) {
        const p = (async () => {
          await Promise.resolve()
          if (onUpdateBlock) {
            await onUpdateBlock(uuid, newContent, textarea)
          } else {
            textarea.value = newContent
          }
        })()
        pendingUpdates.push(p)
        try {
          await p
        } finally {
          pendingUpdates = pendingUpdates.filter(item => item !== p)
        }
      },
    },
    UI: {
      showMsg(msg, status, timeout) {
        toastMessages.push({ msg, status, timeout })
      },
    },
  }

  const sandbox = {
    console: { log() {}, warn() {}, error: console.error },
    setTimeout,
    clearTimeout,
    KeyboardEvent: MockKeyboardEvent,
    parent: { document: doc },
    logseq,
  }
  sandbox.window = sandbox

  vm.runInNewContext(INDEX_JS, sandbox, { filename: "index.js" })

  async function dispatchApp(type, eventObj) {
    const ev = {
      type,
      target: textarea,
      isComposing: false,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true },
      stopPropagation() { this.propagationStopped = true },
      ...eventObj,
    }
    for (const fn of [...(appListeners.get(type) || [])]) {
      const res = fn(ev)
      if (res && typeof res.then === "function") await res
    }
    return ev
  }

  return {
    textarea,
    appListeners,
    emittedKeyups,
    toastMessages,
    async init() {
      await readyPromise
    },
    async flush() {
      await Promise.all(pendingUpdates)
      await new Promise(resolve => setTimeout(resolve, 0))
    },
    setContent(value, selStart = value.length, selEnd = selStart) {
      textarea.value = value
      textarea.selectionStart = selStart
      textarea.selectionEnd = selEnd
    },
    async input(data, { eventType = "input", withBeforeInput = true } = {}) {
      if (withBeforeInput) {
        await dispatchApp("beforeinput", { data })
      }
      const ss = textarea.selectionStart
      const se = textarea.selectionEnd
      textarea.value = textarea.value.slice(0, ss) + data + textarea.value.slice(se)
      textarea.selectionStart = ss + data.length
      textarea.selectionEnd = ss + data.length
      await dispatchApp(eventType, { data })
      await this.flush()
    },
    async keydown(init) {
      const ev = await dispatchApp("keydown", init)
      await this.flush()
      return ev
    },
    async focusout() {
      await dispatchApp("focusout", {})
    },
    cleanup() {
      if (unloadFn) unloadFn()
    },
  }
}

test("rules: 【【 single-char, pair commit, and half-closed convert to [[]] and emit Shift keyup", async () => {
  // Single-char commits
  const h1 = createHarness()
  await h1.init()
  await h1.input("【")
  assert.equal(h1.textarea.value, "【")
  await h1.input("【")
  assert.equal(h1.textarea.value, "[[]]")
  assert.equal(h1.textarea.selectionStart, 2)
  assert.equal(h1.textarea.selectionEnd, 2)
  assert.equal(h1.emittedKeyups.length, 1)
  assert.equal(h1.emittedKeyups[0].key, "Shift")
  assert.equal(h1.emittedKeyups[0].code, "ShiftLeft")
  assert.equal(h1.emittedKeyups[0].shiftKey, false)
  h1.cleanup()

  // IME single commit 【【】】 -> [[]]
  const h2 = createHarness()
  await h2.init()
  await h2.input("【【】】", { eventType: "compositionend" })
  assert.equal(h2.textarea.value, "[[]]")
  assert.equal(h2.textarea.selectionStart, 2)
  assert.equal(h2.emittedKeyups.length, 1)
  h2.cleanup()

  // IME pair commit 【】 inside existing 【|】 -> 【【】|】 -> [[]]
  const h2b = createHarness()
  await h2b.init()
  h2b.setContent("【】", 1, 1)
  await h2b.input("【】", { eventType: "compositionend" })
  assert.equal(h2b.textarea.value, "[[]]")
  assert.equal(h2b.textarea.selectionStart, 2)
  assert.equal(h2b.emittedKeyups.length, 1)
  h2b.cleanup()

  // Half-closed 【【】 with a:"" and a:"】"
  const h3 = createHarness()
  await h3.init()
  await h3.input("【【】", { eventType: "compositionend", withBeforeInput: false })
  assert.equal(h3.textarea.value, "[[]]")
  assert.equal(h3.textarea.selectionStart, 2)
  assert.equal(h3.emittedKeyups.length, 1)
  h3.cleanup()

  const h4 = createHarness()
  await h4.init()
  h4.setContent("】", 0, 0)
  await h4.input("【【】", { eventType: "compositionend", withBeforeInput: false })
  assert.equal(h4.textarea.value, "[[]]")
  assert.equal(h4.textarea.selectionStart, 2)
  h4.cleanup()
})

test("rules: （（ emits two ( keyups and completes (()) cleanly with and without Logseq takeover", async () => {
  // Case A: Mock Logseq handles the second keyup("(") and completes (())
  let parenKeyupCount = 0
  const h1 = createHarness({
    onKeyup(ev, ta) {
      if (ev.key === "(") {
        parenKeyupCount++
        if (parenKeyupCount === 2 && ta.value === "((") {
          ta.value = "(())"
          ta.selectionStart = 2
          ta.selectionEnd = 2
        }
      }
    },
  })
  await h1.init()
  await h1.input("（")
  assert.equal(h1.textarea.value, "（）")
  assert.equal(h1.textarea.selectionStart, 1)
  await h1.input("（")
  assert.equal(h1.emittedKeyups.length, 2)
  assert.equal(h1.emittedKeyups[0].key, "(")
  assert.equal(h1.emittedKeyups[0].code, "Digit9")
  assert.equal(h1.emittedKeyups[0].shiftKey, true)
  assert.equal(h1.textarea.value, "(())")
  assert.equal(h1.textarea.selectionStart, 2)
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(h1.textarea.value, "(())")
  h1.cleanup()

  // Case B: Logseq does NOT handle keyup("("); 80ms fallback completes (())
  const h2 = createHarness()
  await h2.init()
  await h2.input("（（", { eventType: "compositionend", withBeforeInput: false })
  assert.equal(h2.textarea.value, "((")
  assert.equal(h2.emittedKeyups.length, 2)
  await new Promise(resolve => setTimeout(resolve, 110))
  assert.equal(h2.textarea.value, "(())")
  assert.equal(h2.textarea.selectionStart, 2)
  assert.equal(h2.textarea.selectionEnd, 2)
  h2.cleanup()
})

test("rules: punctuation conversions (::, ```, ~~, >, <, {{}}, []) and negative case", async () => {
  const cases = [
    { setup: () => ["：", "："], value: "::", cursor: 2 },
    { setup: () => ["·", "·", "·"], value: "``````", cursor: 3 },
    { setup: () => ["～", "～"], value: "~~~~", cursor: 2 },
    { setup: () => ["》", "》"], value: ">", cursor: 1 },
    { setup: () => ["〉", "》"], value: ">", cursor: 1 },
    { setup: () => ["》", "〉"], value: ">", cursor: 1 },
    { setup: () => ["《", "《"], value: "<", cursor: 1 },
    { setup: () => ["「", "「"], value: "{{}}", cursor: 2 },
    { setup: () => ["【", " "], value: "[]", cursor: 1 },
  ]
  for (const c of cases) {
    const h = createHarness()
    await h.init()
    for (const ch of c.setup()) await h.input(ch)
    assert.equal(h.textarea.value, c.value)
    assert.equal(h.textarea.selectionStart, c.cursor)
    h.cleanup()
  }

  // 《《 with single close and double close (no stray 》)
  const hSingleClose = createHarness()
  await hSingleClose.init()
  hSingleClose.setContent("》", 0, 0)
  await hSingleClose.input("《《", { withBeforeInput: false })
  assert.equal(hSingleClose.textarea.value, "<")
  hSingleClose.cleanup()

  const hDoubleClose = createHarness()
  await hDoubleClose.init()
  await hDoubleClose.input("《")
  assert.equal(hDoubleClose.textarea.value, "《》")
  assert.equal(hDoubleClose.textarea.selectionStart, 1)
  await hDoubleClose.input("《")
  assert.equal(hDoubleClose.textarea.value, "<")
  assert.equal(hDoubleClose.textarea.selectionStart, 1)
  hDoubleClose.cleanup()

  // 「『 variants: with 』, 』」, 」, and empty
  for (const after of ["", "」", "』", "』」"]) {
    const h = createHarness()
    await h.init()
    h.setContent("「" + after, 1, 1)
    await h.input("『")
    assert.equal(h.textarea.value, "{{}}")
    assert.equal(h.textarea.selectionStart, 2)
    h.cleanup()
  }

  // Negative test: cursor placed inside existing 【【 and typing unrelated char does not convert
  const hNeg = createHarness()
  await hNeg.init()
  hNeg.setContent("【【", 1, 1)
  await hNeg.input("a")
  assert.equal(hNeg.textarea.value, "【a【")
  hNeg.cleanup()
})

test("pair behavior: auto-pair, skip closing, space to (), backspace delete pair, single 【 no auto-pair", async () => {
  const h = createHarness()
  await h.init()

  // （ auto-pairs to （|）
  await h.input("（")
  assert.equal(h.textarea.value, "（）")
  assert.equal(h.textarea.selectionStart, 1)

  // Space inside （|） -> (|)
  await h.input(" ")
  assert.equal(h.textarea.value, "()")
  assert.equal(h.textarea.selectionStart, 1)

  // Skip closing ） and 】
  h.setContent("（）", 1, 1)
  await h.input("）")
  assert.equal(h.textarea.value, "（）")
  assert.equal(h.textarea.selectionStart, 2)

  h.setContent("【】", 1, 1)
  await h.input("】")
  assert.equal(h.textarea.value, "【】")
  assert.equal(h.textarea.selectionStart, 2)

  // Backspace deletes pair for （|） and 【|】
  h.setContent("（|）".replace("|", ""), 1, 1)
  const ev1 = await h.keydown({ key: "Backspace" })
  assert.equal(ev1.defaultPrevented, true)
  assert.equal(h.textarea.value, "")
  assert.equal(h.textarea.selectionStart, 0)

  h.setContent("【】", 1, 1)
  const ev2 = await h.keydown({ key: "Backspace" })
  assert.equal(ev2.defaultPrevented, true)
  assert.equal(h.textarea.value, "")
  assert.equal(h.textarea.selectionStart, 0)

  // Single 【 does NOT auto-pair
  await h.input("【")
  assert.equal(h.textarea.value, "【")
  assert.equal(h.textarea.selectionStart, 1)
  h.cleanup()
})

test("selection wrap: single-char, multi-char pair commit, and second-press upgrade", async () => {
  // Single-char 【 -> 【文字】 -> [[文字]] + Shift keyup
  const h1 = createHarness()
  await h1.init()
  h1.setContent("hello 文字 world", 6, 8)
  await h1.input("【")
  assert.equal(h1.textarea.value, "hello 【文字】 world")
  assert.equal(h1.textarea.selectionStart, 7)
  assert.equal(h1.textarea.selectionEnd, 9)

  await h1.input("【")
  assert.equal(h1.textarea.value, "hello [[文字]] world")
  assert.equal(h1.textarea.selectionStart, 10)
  assert.equal(h1.textarea.selectionEnd, 10)
  assert.equal(h1.emittedKeyups.length, 1)
  assert.equal(h1.emittedKeyups[0].key, "Shift")
  h1.cleanup()

  // Multi-char IME pair commit 【】 -> 【文字】 -> [[文字]] + Shift keyup
  const h2 = createHarness()
  await h2.init()
  h2.setContent("文字", 0, 2)
  await h2.input("【】", { eventType: "compositionend" })
  assert.equal(h2.textarea.value, "【文字】")
  assert.equal(h2.textarea.selectionStart, 1)
  assert.equal(h2.textarea.selectionEnd, 3)

  await h2.input("【】", { eventType: "compositionend" })
  assert.equal(h2.textarea.value, "[[文字]]")
  assert.equal(h2.textarea.selectionStart, 4)
  assert.equal(h2.textarea.selectionEnd, 4)
  assert.equal(h2.emittedKeyups.length, 1)
  h2.cleanup()

  // （ -> （文字） -> ((文字)), 「 -> 「文字」 -> {{文字}}, ¥ -> $$文字$$
  const h3 = createHarness()
  await h3.init()
  h3.setContent("文字", 0, 2)
  await h3.input("（")
  assert.equal(h3.textarea.value, "（文字）")
  await h3.input("（")
  assert.equal(h3.textarea.value, "((文字))")

  h3.setContent("查询", 0, 2)
  await h3.input("「")
  assert.equal(h3.textarea.value, "「查询」")
  await h3.input("「")
  assert.equal(h3.textarea.value, "{{查询}}")

  h3.setContent("x+y", 0, 3)
  await h3.input("¥")
  assert.equal(h3.textarea.value, "$$x+y$$")
  h3.cleanup()
})

test("lifecycle & snapshot: focusout clears stale snapshot, cleanup removes listeners, missing container warns", async () => {
  const h = createHarness()
  await h.init()
  assert.equal(h.appListeners.get("focusout").length, 1)

  // Stale selection snapshot cleared by focusout
  h.setContent("文字", 0, 2)
  await h.input("a", { withBeforeInput: true })
  // Create a beforeinput with selection, then blur via focusout before input arrives
  h.setContent("文字", 0, 2)
  for (const fn of h.appListeners.get("beforeinput")) {
    fn({ target: h.textarea, data: "【" })
  }
  await h.focusout()
  await h.input("【", { withBeforeInput: false })
  assert.equal(h.textarea.value, "【")

  h.cleanup()
  for (const list of h.appListeners.values()) {
    assert.equal(list.length, 0)
  }

  // Missing #app-container triggers warning toast
  const hMissing = createHarness({ withAppContainer: false })
  await hMissing.init()
  assert.equal(hMissing.toastMessages.length, 1)
  assert.equal(hMissing.toastMessages[0].status, "warning")
})

test("#mock-text sync guard: waits for mirror DOM before Shift keyup and skips on timeout", async () => {
  // Case A: delayed #mock-text sync (18 <= selectionStart 18 -> grows to 21 after 30ms)
  const mockTextA = { children: Array(18) }
  let seenMockLenOnKeyup = null
  const hA = createHarness({
    mockText: mockTextA,
    onKeyup(ev) {
      if (ev.key === "Shift") seenMockLenOnKeyup = mockTextA.children.length
    },
  })
  await hA.init()
  hA.setContent("这是一段测试内容【这是一段测试内容】", 9, 17)
  setTimeout(() => {
    mockTextA.children = Array(21)
  }, 30)
  await hA.input("【")
  assert.equal(hA.textarea.value, "这是一段测试内容[[这是一段测试内容]]")
  assert.equal(hA.textarea.selectionStart, 18)
  assert.equal(hA.emittedKeyups.length, 1)
  assert.equal(seenMockLenOnKeyup, 21)
  hA.cleanup()

  // Case B: #mock-text stays stale -> skips Shift keyup after timeout while text upgrade still succeeds
  const mockTextB = { children: Array(10) }
  const hB = createHarness({ mockText: mockTextB })
  await hB.init()
  hB.setContent("这是一段测试内容【这是一段测试内容】", 9, 17)
  await hB.input("【")
  assert.equal(hB.textarea.value, "这是一段测试内容[[这是一段测试内容]]")
  assert.equal(hB.textarea.selectionStart, 18)
  assert.equal(hB.emittedKeyups.length, 0)
  hB.cleanup()
})
