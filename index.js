// logseq-plugin-cn-typing — 中文输入法标点适配
// 纯原生 JS，零依赖、零构建。改完刷新插件即生效。
//
// 功能：
//   A. 中文标点 → Logseq 语法转换（【【 → [[]]、（（ → ((、：： → :: 等）
//   B. IME 行为矫正（成对补全 / 跳过重复闭合符 / 退格删成对）
//   C. 选中文字一键包裹（【 + 选中 → 【text】；再 【 → [[text]]）
//
// 兼容：豆包 / 微信键盘 / 微软拼音（其他中文 IME 同思路可扩）
//
// 实现思路（与原版 smart-typing 的本质区别）：
//   不区分 IME 上屏粒度（单字符 vs 成对 "【】" 一次性 commit），
//   只在 input/compositionend 后对当前 textarea 文本做"模式匹配"：
//   光标前 + 光标后 满足规则即整体改写——任意 IME 的事件流都能覆盖。

(function () {
  "use strict"

  // ---------- 配对字符表 ----------
  const PAIR_OPEN = "（「『《〈“‘"
  const PAIR_CLOSE = "）」』》〉”’"
  const PUNC = /^[!@#$%^&*\-+=_,./?;:！¥…—，。？；：\s]$/

  // 【/】 刻意不进 PAIR_OPEN/PAIR_CLOSE —— 那两张表还驱动「开括号自动补全」，
  // 加进去会让单敲一个 【 被补成 【】。这里单列，只给「退格成对删除」和
  // 「闭合符跳过」用。
  const EXTRA_PAIRS = { "【": "】" }

  function closeOf(openCh) {
    const i = PAIR_OPEN.indexOf(openCh)
    return i > -1 ? PAIR_CLOSE[i] : EXTRA_PAIRS[openCh] || null
  }
  function isCloseChar(ch) {
    return PAIR_CLOSE.includes(ch) || Object.values(EXTRA_PAIRS).includes(ch)
  }

  // 输入 “ 时当作 ” 处理（闭合符跳过逻辑用）；同理 ‘ → ’
  function toClose(ch) {
    if (ch === "“") return "”"
    if (ch === "‘") return "’"
    return ch
  }
  function openIndex(ch) {
    if (ch === "”") return PAIR_OPEN.indexOf("“")
    if (ch === "’") return PAIR_OPEN.indexOf("‘")
    return PAIR_OPEN.indexOf(ch)
  }

  // ---------- 转换规则 ----------
  //   b : 光标前需匹配的字符串
  //   a : 光标后需匹配的前缀字符串
  //   r : 替换为，"|" 代表光标最终位置（无 | 则光标置于替换串末尾）
  // 触发条件：刚输入的字符 == r.b 的最后一个字符
  //   （由此避免：仅是把光标移到已有的 【【 中间打字就被误转）
  const RULES = [
    // —— 【【 → [[ ]]（双链，核心）——
    // 写回后合成一次 keyup(Shift) 触发页面搜索：Logseq 的「在 [[ ]] 里打字就弹搜索」
    // 分支要求 keyup 不是 IME 处理的按键，中文输入法下真实 keyup 恒为 Process，
    // 所以必须由插件补一个它认识的键。用 Shift 是因为它不在方向键/括号集合里，
    // 即使包裹判定意外失效也不会多插一对括号，且 Logseq 不会把它记进 last-key-code。
    { b: "【【】】", a: "",    r: "[[|]]", emit: { key: "Shift", times: 1 } },
    { b: "【【】",  a: "】",  r: "[[|]]", emit: { key: "Shift", times: 1 } },
    { b: "【【】",  a: "",    r: "[[|]]", emit: { key: "Shift", times: 1 } },
    { b: "【【",   a: "】】", r: "[[|]]", emit: { key: "Shift", times: 1 } },
    { b: "【【",   a: "】",   r: "[[|]]", emit: { key: "Shift", times: 1 } },
    { b: "【【",   a: "",     r: "[[|]]", emit: { key: "Shift", times: 1 } },
    // —— 残留 】 落进已转换的 [[ ]] 时清理 ——
    { b: "[[【】】", a: "]]", r: "[[|]]" },
    { b: "[[【】",  a: "]]",  r: "[[|]]" },
    { b: "[[【",    a: "】]]",r: "[[|]]" },
    { b: "[[】】",  a: "]]",  r: "[[|]]" },
    { b: "[[】",    a: "]]",  r: "[[|]]" },
    { b: "[】",     a: "]",   r: "[|]"   },
    // —— 【 + 空格 → [] ——
    { b: "【 ",    a: "】",   r: "[|]"   },
    { b: "【 ",    a: "",     r: "[|]"   },
    // —— （（ → ((（块引用）——
    // 只产出未闭合的 ((，由 Logseq 自己的 keyup 分支补 (()) 并开块搜索：
    // 该分支要求「文本尚未被 (( )) 包裹」，插件若直接写 (()) 就永远触发不了。
    // emit 表示写回后要合成的 keyup：{ key, times }，见 emitBracketTrigger。
    { b: "（（））", a: "",  r: "((", emit: { key: "(", times: 2 } },
    { b: "（（）",  a: "）",  r: "((", emit: { key: "(", times: 2 } },
    { b: "（（）",  a: "",    r: "((", emit: { key: "(", times: 2 } },
    // —— 多余的 ） 落进已转换的 (()) 时清理 ——（（（）提前转换后晚到的闭合符）
    { b: "((）",   a: "))",  r: "((|))" },
    { b: "（（",   a: "））", r: "((", emit: { key: "(", times: 2 } },
    { b: "（（",   a: "）",   r: "((", emit: { key: "(", times: 2 } },
    { b: "（（",   a: "",     r: "((", emit: { key: "(", times: 2 } },
    // —— ：： → ::（属性）——
    { b: "：：",   a: "",     r: "::"     },
    // —— ··· → 代码块 ——
    { b: "···",    a: "",     r: "```|```" },
    // —— ～～ → 删除线 ——
    { b: "～～",   a: "",     r: "~~|~~"  },
    // —— 》》 等 → >（引用）——
    { b: "》》",   a: "",     r: ">"      },
    { b: "〉》",   a: "",     r: ">"      },
    { b: "》〉",   a: "",     r: ">"      },
    // —— 《〈 组合 → <（避开 HTML 被吃）——（穷举四种开+两种闭）
    ...combos(["《", "〈"], ["》", "〉"], "<"),
    // —— 「「 → {{ }}（Logseq 查询/模板）——
    { b: "「「」」", a: "",   r: "{{|}}"  },
    { b: "「「」",  a: "」",  r: "{{|}}"  },
    { b: "「「",   a: "」」", r: "{{|}}"  },
    { b: "「「",   a: "」",   r: "{{|}}"  },
    { b: "「「",   a: "",     r: "{{|}}"  },
    { b: "「『",   a: "』」", r: "{{|}}"  },
    { b: "「『",   a: "』",   r: "{{|}}"  },
    { b: "「『",   a: "」",   r: "{{|}}"  },
    { b: "「『",   a: "",     r: "{{|}}"  },
  ]
  // 长 b 优先、长 a 优先（防止短规则先吃掉长模式）
  RULES.sort((x, y) =>
    y.b.length - x.b.length || y.a.length - x.a.length)

  function combos(opens, closes, repl) {
    const out = []
    for (const o1 of opens)
      for (const o2 of opens) {
        for (const c1 of closes)
          for (const c2 of closes) out.push({ b: o1 + o2, a: c1 + c2, r: repl })
        for (const c of closes) out.push({ b: o1 + o2, a: c, r: repl })
        // IME 不自动补闭合符时也要能触发：补一档 a:"" 变体（排序时同 b 长者 a 长者优先）
        out.push({ b: o1 + o2, a: "", r: repl })
      }
    return out
  }

  // ---------- 选中文字包裹表 ----------
  // [识别字符, 开, 闭]
  const WRAPS = [
    ['"', '"', '"'], ["'", "'", "'"],
    ["(", "(", ")"], ["[", "[", "]"],
    ["$", "$$", "$$"], ["¥", "$$", "$$"], ["￥", "$$", "$$"],
    ["（", "（", "）"], ["【", "【", "】"],
    ["「", "「", "」"], ["『", "『", "』"], ["《", "《", "》"],
    ["·", "`", "`"], ["\u201C", "\u201C", "\u201D"], ["\u2018", "\u2018", "\u2019"],
    ["～", "~~", "~~"], ["«", "«", "»"],
  ]

  // ---------- Logseq 编辑器适配 ----------
  function isBlockTextarea(el) {
    if (!el || el.nodeName !== "TEXTAREA") return false
    if (el.closest && el.closest(".block-editor")) return true
    return /^edit-block-\d+-/.test(el.id || "")
  }
  function getBlockUUID(el) {
    const m = (el.id || "").match(/^edit-block-\d+-(.+)$/)
    if (m) return m[1]
    const b = el.closest && el.closest("[blockid]")
    return b ? b.getAttribute("blockid") : null
  }

  // beforeinput 快照：选区检测 + Windows IME 去重 hack
  let snapshot = {}

  // updateBlock 是异步的：等待期间若用户继续输入，写回的仍是按旧文本算出的内容，
  // 之后 Logseq 重渲染会把新敲的字冲掉。转换窗口内临时只读 + 忽略后续事件。
  let busy = false

  async function rewrite(textarea, uuid, newContent, selStart, selEnd) {
    if (!uuid) return false
    busy = true
    textarea.readOnly = true
    try {
      await logseq.Editor.updateBlock(uuid, newContent)
    } catch (err) {
      console.error("[cn-ime] updateBlock failed:", err)
      return false
    } finally {
      textarea.readOnly = false
      busy = false
    }
    textarea.focus()
    if (selStart != null) {
      textarea.setSelectionRange(selStart, selEnd == null ? selStart : selEnd)
    }
    return true
  }

  // 合成 keyup，撬动 Logseq 的原生括号分支。
  // Logseq 的 keyup 分支要求「上一次记录的 key 也等于当前 key」，所以要连发两次：
  // 第一次只负责把 last-key-code 刷成该键，第二次才凑齐条件。
  // 插件自身不监听 keyup，合成事件不会被自己再处理一遍。
  function emitKeyup(textarea, key) {
    const opts = key === "Shift"
      ? { key: "Shift", code: "ShiftLeft", shiftKey: false }
      : key === "("
        ? { key: "(", code: "Digit9", shiftKey: true }
        : { key }
    textarea.dispatchEvent(new KeyboardEvent("keyup", {
      ...opts,
      bubbles: true,
      cancelable: true,
    }))
  }

  // Logseq 的 get_caret_pos 通过镜像容器 #mock-text 的子节点按 selectionStart 索引定位；
  // updateBlock 拉长文本后（尤其是块末尾包裹），若 #mock-text 尚未重渲染，越界会返回 null，
  // 导致 last_index_of("", "[[") + 2 === 2，把整段从第 2 个字符起误当页面名。
  async function waitForMockTextReady(textarea, timeoutMs = 150) {
    await new Promise(resolve => setTimeout(resolve, 0))
    if (!textarea.isConnected) return false
    const doc = parent && parent.document
    if (!doc || typeof doc.getElementById !== "function") return true
    const mock = doc.getElementById("mock-text")
    if (!mock || !mock.children) return true
    const deadline = Date.now() + timeoutMs
    while (true) {
      if (!textarea.isConnected) return false
      const m = doc.getElementById("mock-text")
      if (!m || !m.children) return true
      if (m.children.length > textarea.selectionStart) return true
      if (Date.now() >= deadline) return false
      await new Promise(resolve => setTimeout(resolve, 16))
    }
  }

  async function emitBracketTrigger(textarea, emit, fallback) {
    const ready = await waitForMockTextReady(textarea)
    if (!textarea.isConnected) return
    if (ready) {
      for (let i = 0; i < emit.times; i++) {
        emitKeyup(textarea, emit.key)
        if (i < emit.times - 1) await new Promise(resolve => setTimeout(resolve, 0))
      }
    }
    if (fallback) {
      setTimeout(() => {
        if (textarea.isConnected && !busy &&
            textarea.value === fallback.expectedValue &&
            textarea.selectionStart === fallback.expectedCursor &&
            textarea.selectionEnd === fallback.expectedCursor) {
          rewrite(textarea, fallback.uuid, fallback.degradedValue, fallback.degradedCursor)
        }
      }, 80)
    }
  }

  // ---------- 事件处理 ----------
  function onKeyDown(e) {
    if (!isBlockTextarea(e.target) || e.isComposing || e.repeat) return
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (busy) return
    const t = e.target

    // 阻止 Logseq 对"选中文字"的原生括号包裹（和我们的包裹冲突）
    if (((e.shiftKey && e.code === "Digit9") ||
         (!e.shiftKey && e.code === "BracketLeft")) &&
        t.selectionStart !== t.selectionEnd) {
      e.stopPropagation()
    }

    // 退格删除成对括号
    if (e.key === "Backspace" && t.selectionStart === t.selectionEnd) {
      const prev = t.value[t.selectionStart - 1]
      const next = t.value[t.selectionStart]
      const close = closeOf(prev)
      if (close && next === close) {
        e.preventDefault()
        const uuid = getBlockUUID(t)
        const p = t.selectionStart
        rewrite(t, uuid,
          t.value.slice(0, p - 1) + t.value.slice(p + 1),
          p - 1)
      }
    }
  }

  function onBeforeInput(e) {
    if (!isBlockTextarea(e.target) || e.data == null) return
    // Windows IME 会连发 beforeinput，选区存在时仅记录第一次
    if (snapshot.selectionStart !== snapshot.selectionEnd &&
        e.data.length === 1 && e.data === snapshot.data) return
    const t = e.target
    snapshot = {
      data: e.data,
      value: t.value,
      selectionStart: t.selectionStart,
      selectionEnd: t.selectionEnd,
    }
  }

  function resolveWrapKey(data) {
    if (data.length === 1) return data
    if (data.length === 2) {
      const w = WRAPS.find(item => item[1] + item[2] === data)
      return w ? w[0] : null
    }
    return null
  }

  async function onInput(e) {
    if (e.data == null || !isBlockTextarea(e.target) || e.isComposing || busy) return
    const t = e.target
    const before = snapshot
    snapshot = {}
    const data = e.data

    // 1) 选区包裹（选中文字后输入配对符）
    const wrapKey = resolveWrapKey(data)
    if (before.selectionStart !== undefined &&
        before.selectionStart !== before.selectionEnd &&
        wrapKey != null &&
        before.value.slice(before.selectionStart, before.selectionEnd) !== data) {
      if (await handleSelectionWrap(t, before, wrapKey)) return
    }

    // 2) 规则转换（中文标点 → Logseq 语法）
    if (await handleRules(t, data)) return

    // 3) 配对补全 / 跳过 / （ ）空格转 ()
    await handlePairBehavior(t, data)
  }

  async function handleRules(t, data) {
    const pos = t.selectionStart
    if (pos == null) return false
    const before = t.value.slice(0, pos)
    const after = t.value.slice(pos)
    const lastChar = data[data.length - 1]
    for (const r of RULES) {
      if (lastChar !== r.b[r.b.length - 1]) continue
      if (!before.endsWith(r.b) || !after.startsWith(r.a)) continue
      const startPos = pos - r.b.length
      const endPos = pos + r.a.length
      const barIdx = r.r.indexOf("|")
      const repl = r.r.replace("|", "")
      const cursor = startPos + (barIdx < 0 ? repl.length : barIdx)
      const uuid = getBlockUUID(t)
      const newContent = t.value.slice(0, startPos) + repl + t.value.slice(endPos)
      const ok = await rewrite(t, uuid, newContent, cursor)
      if (ok && r.emit) {
        const fallback = r.emit.key === "(" && repl === "(("
          ? {
              uuid,
              expectedValue: newContent,
              expectedCursor: cursor,
              degradedValue: newContent.slice(0, cursor) + "))" + newContent.slice(cursor),
              degradedCursor: cursor,
            }
          : null
        await emitBracketTrigger(t, r.emit, fallback)
      }
      return ok
    }
    return false
  }

  async function handlePairBehavior(t, data) {
    if (data.length !== 1) return false
    const ch = data
    const pos = t.selectionStart
    const prevChar = t.value[pos - 2]   // 刚输入字符的前一个字符
    const nextChar = t.value[pos]       // 光标后字符
    const uuid = getBlockUUID(t)
    if (!uuid) return false

    // （|） 中按空格 → ()
    if (ch === " " && prevChar === "（" && nextChar === "）") {
      return await rewrite(t, uuid,
        t.value.slice(0, pos - 2) + "()" + t.value.slice(pos + 1),
        pos - 1)
    }

    // 输入闭合符且光标后已是同一闭合符 → 跳过（不重复输入）
    const closeCh = toClose(ch)
    if (isCloseChar(closeCh) && nextChar === closeCh) {
      return await rewrite(t, uuid,
        t.value.slice(0, pos - 1) + t.value.slice(pos),
        pos)
    }

    // 开括号补全（光标后为空 / 闭合符 / 标点时）
    const i = openIndex(ch)
    if (i > -1 &&
        nextChar !== PAIR_CLOSE[i] &&
        (nextChar === "" || nextChar == null ||
         PAIR_CLOSE.includes(nextChar) || PUNC.test(nextChar))) {
      return await rewrite(t, uuid,
        t.value.slice(0, pos - 1) + PAIR_OPEN[i] + PAIR_CLOSE[i] + t.value.slice(pos),
        pos)
    }
    return false
  }

  async function handleSelectionWrap(t, before, data) {
    const ch = data
    const ss = before.selectionStart
    const se = before.selectionEnd
    const text = before.value.slice(ss, se)
    const prevChar = before.value[ss - 1]
    const nextChar = before.value[se]
    const uuid = getBlockUUID(t)
    if (!uuid) return false

    // 第二次输入 → Logseq 语法
    if ((ch === "【" || ch === "[") && prevChar === "【" && nextChar === "】") {
      const newContent = before.value.slice(0, ss - 1) + "[[" + text + "]]" + before.value.slice(se + 1)
      // 光标收拢到 ]] 之前（等同手打 [[测试 的状态），再合成 Shift keyup 弹出页面搜索：
      // 与 【【 规则同机制（§3.7），否则包裹出来的 [[ ]] 只是纯文本、不弹关联页提示
      const ok = await rewrite(t, uuid, newContent, ss + 1 + text.length)
      if (ok) await emitBracketTrigger(t, { key: "Shift", times: 1 })
      return ok
    }
    if ((ch === "（" || ch === "(") && prevChar === "（" && nextChar === "）") {
      const newContent = before.value.slice(0, ss - 1) + "((" + text + "))" + before.value.slice(se + 1)
      return await rewrite(t, uuid, newContent, ss + 1, ss + 1 + text.length)
    }
    if ((ch === "「" || ch === "『") && prevChar === "「" && nextChar === "」") {
      const newContent = before.value.slice(0, ss - 1) + "{{" + text + "}}" + before.value.slice(se + 1)
      return await rewrite(t, uuid, newContent, ss + 1, ss + 1 + text.length)
    }

    // 通用包裹
    const w = WRAPS.find(w => w[0] === ch)
    if (w) {
      const newContent = before.value.slice(0, ss) + w[1] + text + w[2] + before.value.slice(se)
      return await rewrite(t, uuid, newContent,
        ss + w[1].length, ss + w[1].length + text.length)
    }
    return false
  }

  // ---------- 生命周期 ----------
  let _app = null
  function onFocusOut() {
    snapshot = {}
  }
  function main() {
    _app = parent.document.getElementById("app-container")
    if (!_app) {
      console.warn("[cn-ime] #app-container not found — 插件未加载（可能 Logseq 编辑器架构变更）")
      logseq.UI.showMsg(
        "CN Typing Helper 未生效：未找到 Logseq 编辑器容器（可能 Logseq 编辑器架构变更）",
        "warning",
        6000,
      )
      return
    }
    _app.addEventListener("keydown", onKeyDown)
    _app.addEventListener("beforeinput", onBeforeInput)
    _app.addEventListener("input", onInput)
    _app.addEventListener("compositionend", onInput)
    _app.addEventListener("focusout", onFocusOut)
    console.log("#cn-ime loaded")
  }
  function cleanup() {
    if (!_app) return
    _app.removeEventListener("focusout", onFocusOut)
    _app.removeEventListener("compositionend", onInput)
    _app.removeEventListener("input", onInput)
    _app.removeEventListener("beforeinput", onBeforeInput)
    _app.removeEventListener("keydown", onKeyDown)
    _app = null
    snapshot = {}
    busy = false
  }

  logseq.ready(main).catch(console.error)
  logseq.beforeunload && logseq.beforeunload(cleanup)
})()
