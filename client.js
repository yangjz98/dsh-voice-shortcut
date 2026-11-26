/**
 * dsh-voice-shortcut — 给应用自带的语音输入按钮加一个可自定义的键盘快捷键。
 *
 * 不自己录音、不自己识别：麦克风和"停止/取消"按钮都是 voice-input 插件渲染的，
 * 本插件只负责把按键变成"点那个按钮"。
 *
 *   默认 Alt+V（可在 侧栏 Plugins 面板 → dsh-voice-shortcut 详情页里改成任意组合键）
 *          空闲时：点麦克风按钮开始录音
 *          录音中：点"停止并识别"(■)，把文字插到光标处
 *          识别中：什么都不点（别把这次的识别结果扔掉）
 *          feedback(未识别到语音/识别失败)：点那个"重新录音"麦克风，直接再来一遍
 *   Esc    完全交给 voice-input 自己处理：录音中它取消，刚说完话的
 *          feedback(未识别到语音) 阶段没有可取消的东西，Esc 无效果。
 *          本插件只在语音行开着时用 Esc 点那个 ×（见 findDismissButton）。
 *
 * 为什么不能用 aria-label 里带"取消"的按钮来"停止"：
 *   voice-input 的 cancel() 是 abort + 回到 idle，**不会**发识别请求。
 *   录音中那个 × 圆钮的 label 就是"取消"，点了等于丢弃这段录音。
 *   真正"停止并识别"的是 [data-voice-activity="recording"] 里 label 为
 *   "停止并识别"(stop) 的圆钮。所以这里按 label 精确挑，绝不猜按钮顺序。
 *
 * 快捷键存在浏览器 localStorage（键 `dsh-voice-shortcut:binding`），只影响本机：
 * 改完立即生效，不用重启。设置入口是侧栏 Plugins 面板里的本插件详情页
 * （`plugins.bundle.config` 槽位；0.2.2 的 设置 → 插件 只渲染 apps 自己的 tab，
 * 没有 `settings.plugin.item` 这个槽）。
 */
window.__ModuleLoader__.load({
  // 必须与 package.json 的 name 完全一致：客户端模块按包名注册，
  // 写成别的 id（例如旧的 @local/voice-shortcut）模块就永远不会被装载。
  id: 'dsh-voice-shortcut',
  factory(require) {
    const React = require('react')
    const NS = 'voice-shortcut'
    // 日志默认关：要看调试信息就设 window.__VOICE_SHORTCUT_DEBUG__ = true 再刷新。
    const debug = globalThis.__VOICE_SHORTCUT_DEBUG__ === true
    if (debug === true) console.info('[voice-shortcut] client plugin loaded')

    // 与 voice-input 插件的 zh/en 文案一致：靠 label 认按钮，不靠 class 名。
    const START_LABELS = ['开始录音', 'Start recording']
    const STOP_LABELS = ['停止并识别', 'Stop and transcribe']
    const RETRY_LABELS = ['重新录音', 'Record again']
    const CANCEL_LABELS = ['取消', 'Cancel']
    const DISCARD_LABELS = ['丢弃识别文字', 'Discard']
    const SETUP_LABELS = ['打开语音输入引导', 'Set up voice input'] // 模型没就绪时点它=打开安装引导
    const RECORDING = 'recording'
    const BUSY = new Set(['requesting', 'transcribing'])

    // ⌘ 只在 Mac 上成立；Windows/Linux 上写 Meta 没人看得懂。
    const IS_MAC = /Mac|iPhone|iPad|iPod/.test(globalThis.navigator?.platform ?? '')
    const META_LABEL = IS_MAC ? '⌘' : 'Win'

    const TEXT = {
      zh: {
        title: '语音输入快捷键',
        description: '按一次开始录音，再按一次停止并识别。默认只认左 Alt+V，右 Alt 留给其它程序。',
        change: '修改快捷键',
        cancelRecording: '取消录制',
        reset: '恢复默认',
        captureHint: '请按下新的组合键（按哪一侧的修饰键就记哪一侧），Esc 取消。',
        needModifier: `这个组合键不能用：至少要包含 Ctrl、Alt 或 ${META_LABEL}，否则在输入框里打字会误触发。`,
        needKey: '这个键无法识别（可能是输入法或系统占用的键），请换一个。',
        modifierOnly: '只按修饰键不算，请再按一个字母、数字或功能键。',
        altGraph: 'AltGr 组合键不能用作快捷键，它会和输入特殊字符冲突。',
        reserved: '这个组合键是系统或编辑器的常用快捷键（复制、粘贴、撤销等），请换一个。',
        saveFailed: '已在本机生效，但浏览器存储不可用，刷新后会恢复默认。',
        defaultLabel: '当前为默认按键',
        strictLabel: '区分左右修饰键（左/右 Ctrl、Alt、Shift、Win 算不同的键）',
      },
      en: {
        title: 'Voice input shortcut',
        description: 'Press once to record, press again to stop and transcribe. Left Alt+V by default; the right Alt stays free for other apps.',
        change: 'Change shortcut',
        cancelRecording: 'Cancel recording',
        reset: 'Reset to default',
        captureHint: 'Press the new combination (whichever side you press is the side recorded). Esc cancels.',
        needModifier: 'That combination cannot be used: include Ctrl, Alt, or ⌘, otherwise typing in the composer triggers it.',
        needKey: 'That key cannot be identified; try another one.',
        modifierOnly: 'Modifier keys alone are not enough; press a letter, digit, or function key too.',
        altGraph: 'AltGr combinations cannot be used: they conflict with typing special characters.',
        reserved: 'That is a system or editor shortcut (copy, paste, undo…). Choose another one.',
        saveFailed: 'Active now, but browser storage is unavailable — a refresh restores the default.',
        defaultLabel: 'Using the default shortcut',
        strictLabel: 'Tell left and right modifiers apart (Left/Right Ctrl, Alt, Shift, Win are different keys)',
      },
    }

    const has = (list, value) => list.includes(value)

    // -------------------------------------------------------------------------
    // 快捷键绑定：存 localStorage，改完立即生效（keydown 每次都读当前值）
    // -------------------------------------------------------------------------

    const STORAGE_KEY = 'dsh-voice-shortcut:binding'
    // 左右分开算：不只有 Alt，Ctrl/Shift/Meta 也都有左右两个物理键。
    // sides 记录每个修饰键录的是哪一侧：'left' | 'right' | 'any'（any = 不分左右）。
    // strictSides=false 时整体不区分，任何一侧都算（给"我就想 Ctrl 随便哪边"的人）。
    const MODIFIERS = ['ctrl', 'alt', 'shift', 'meta']
    const MODIFIER_LABELS = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: META_LABEL }
    const SIDE_PREFIX = { left: 'L', right: 'R', any: '' }
    const SIDES = new Set(['left', 'right', 'any'])
    const DEFAULT_SIDES = { ctrl: 'any', alt: 'left', shift: 'any', meta: 'any' }
    const DEFAULT_BINDING = {
      code: 'KeyV',
      ctrl: false,
      alt: true,
      shift: false,
      meta: false,
      sides: { ...DEFAULT_SIDES },
      strictSides: true,
    }

    // 每个修饰键左右两侧现在是否按着。keydown 的 event.location 说的是
    // "这个 key 本身"（按 V 时永远是 0），所以左右只能自己跟踪。
    const heldMods = {
      ctrl: { left: false, right: false },
      alt: { left: false, right: false },
      shift: { left: false, right: false },
      meta: { left: false, right: false },
    }
    const MODIFIER_CODE_MAP = new Map([
      ['ControlLeft', ['ctrl', 'left']],
      ['ControlRight', ['ctrl', 'right']],
      ['AltLeft', ['alt', 'left']],
      ['AltRight', ['alt', 'right']],
      ['ShiftLeft', ['shift', 'left']],
      ['ShiftRight', ['shift', 'right']],
      ['MetaLeft', ['meta', 'left']],
      ['MetaRight', ['meta', 'right']],
      ['OSLeft', ['meta', 'left']],
      ['OSRight', ['meta', 'right']],
    ])

    /** 记录某个修饰键的按下/抬起；event 是 keydown 或 keyup 都行。 */
    function trackModifier(event) {
      const pair = MODIFIER_CODE_MAP.get(event.code)
      if (pair === undefined) return
      const state = heldMods[pair[0]]
      state[pair[1]] = event.type !== 'keyup'
    }

    function resetMods() {
      for (const mod of MODIFIERS) {
        heldMods[mod].left = false
        heldMods[mod].right = false
      }
    }

    /** 一侧现在按着 → 'left'/'right'；两侧都按着或都没按 → 'any'（判断不了就不强求）。 */
    function sideFrom(state) {
      if (state === undefined || state === null) return 'any'
      if (state.left === true && state.right !== true) return 'left'
      if (state.right === true && state.left !== true) return 'right'
      return 'any'
    }
    const MODIFIER_CODES = new Set(MODIFIER_CODE_MAP.keys())
    // 浏览器/输入法偶尔给出这些 code：存下来就是永远匹配不上的死绑定
    const UNUSABLE_CODES = new Set(['Unidentified', 'Dead', 'Process', 'Compose'])
    // 编辑器/系统常用快捷键：录成语音键会劫持复制粘贴
    const RESERVED_CODES = new Set([
      'KeyA', 'KeyC', 'KeyV', 'KeyX', 'KeyZ', 'KeyY',
      'KeyS', 'KeyF', 'KeyP', 'KeyW', 'KeyT', 'KeyN',
    ])

    /**
     * 校验并规范化一个绑定。要求至少一个非 Shift 的修饰键：
     * 光按 Ctrl/Alt/Meta 加上任意键不会和"在输入框里打字"撞车，纯字母会。
     * 另外挡掉浏览器给的不可用 code（输入法/系统占用）和单独一个修饰键。
     */
    function normalizeBinding(candidate) {
      if (candidate === undefined || candidate === null || typeof candidate !== 'object') return undefined
      const code = candidate.code
      if (typeof code !== 'string' || code.length === 0) return undefined
      if (UNUSABLE_CODES.has(code) === true || MODIFIER_CODES.has(code) === true) return undefined
      if (isReservedCombo(candidate) === true) return undefined
      const alt = candidate.alt === true
      const ctrl = candidate.ctrl === true
      const meta = candidate.meta === true
      const shift = candidate.shift === true
      if (alt !== true && ctrl !== true && meta !== true) return undefined
      // sides 的默认值只影响"从旧版本存下来的绑定"和外部 API 调用：
      //   alt 缺省 = 左 Alt（1.1.0 的行为，右 Alt 留给别人）
      //   其它缺省 = any（1.0.0 的绑定没有这一层，不能因为升级就失效）
      const raw = candidate.sides !== null && typeof candidate.sides === 'object' ? candidate.sides : {}
      const sides = {}
      for (const mod of MODIFIERS) {
        const enabled = candidate[mod] === true
        if (enabled !== true) {
          sides[mod] = 'any'
          continue
        }
        let side = raw[mod]
        if (side === undefined && mod === 'alt') side = candidate.altSide
        sides[mod] = SIDES.has(side) === true ? side : (mod === 'alt' ? 'left' : 'any')
      }
      return { code, ctrl, alt, shift, meta, sides, strictSides: candidate.strictSides !== false }
    }

    /** 这是编辑器/系统的常用快捷键吗（Ctrl/Cmd 系，且没按 Alt）。 */
    function isReservedCombo(candidate) {
      if (candidate.alt === true) return false
      if (candidate.ctrl !== true && candidate.meta !== true) return false
      return RESERVED_CODES.has(candidate.code)
    }

    /**
     * 把一次 keydown 翻译成"录到的绑定"或"为什么不行"。
     * 设置卡片和测试共用这一个纯函数，别在 effect 里另写一套判断。
     *   { kind: 'ignore' }        输入法正在组字等：什么都不做
     *   { kind: 'escape' }        Esc：退出录制并吞掉按键
     *   { kind: 'release' }       Tab：退出录制但**放行**按键（否则焦点出不去）
     *   { kind: 'error', key }    文案 key：modifierOnly | altGraph | reserved | needKey | needModifier
     *   { kind: 'binding', binding }
     */
    function classifyCapture(event, held = heldMods) {
      if (event.isComposing === true) return { kind: 'ignore' }
      if (event.code === 'Escape' || event.key === 'Escape') return { kind: 'escape' }
      if (event.code === 'Tab') return { kind: 'release' }
      // AltGr 在 Windows 上是 Ctrl+Alt：录进来会变成"打特殊字符就触发录音"
      if (typeof event.getModifierState === 'function' && event.getModifierState('AltGraph') === true) {
        return { kind: 'error', key: 'altGraph' }
      }
      if (MODIFIER_CODES.has(event.code)) return { kind: 'error', key: 'modifierOnly' }
      const candidate = {
        code: event.code,
        ctrl: event.ctrlKey === true,
        alt: event.altKey === true,
        shift: event.shiftKey === true,
        meta: event.metaKey === true,
        sides: {
          ctrl: event.ctrlKey === true ? sideFrom(held?.ctrl) : 'any',
          alt: event.altKey === true ? sideFrom(held?.alt) : 'any',
          shift: event.shiftKey === true ? sideFrom(held?.shift) : 'any',
          meta: event.metaKey === true ? sideFrom(held?.meta) : 'any',
        },
        // 录新键时沿用当前的"是否区分左右"偏好
        strictSides: binding.strictSides !== false,
      }
      if (isReservedCombo(candidate) === true) return { kind: 'error', key: 'reserved' }
      const next = normalizeBinding(candidate)
      if (next === undefined) {
        return { kind: 'error', key: UNUSABLE_CODES.has(event.code) === true ? 'needKey' : 'needModifier' }
      }
      return { kind: 'binding', binding: next }
    }

    function keyLabel(code) {
      if (/^Key[A-Z]$/.test(code)) return code.slice(3)
      if (/^Digit[0-9]$/.test(code)) return code.slice(5)
      if (/^Numpad[0-9]$/.test(code)) return `Num${code.slice(6)}`
      if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code
      const NAMED = {
        Space: 'Space',
        Slash: '/',
        Backslash: '\\',
        Comma: ',',
        Period: '.',
        Semicolon: ';',
        Quote: "'",
        BracketLeft: '[',
        BracketRight: ']',
        Minus: '-',
        Equal: '=',
        Backquote: '`',
        ArrowUp: '↑',
        ArrowDown: '↓',
        ArrowLeft: '←',
        ArrowRight: '→',
        Home: 'Home',
        End: 'End',
        PageUp: 'PageUp',
        PageDown: 'PageDown',
        Insert: 'Insert',
        Delete: 'Delete',
        Backspace: 'Backspace',
        Enter: 'Enter',
        Tab: 'Tab',
      }
      return NAMED[code] ?? code
    }

    /** 当前绑定的人类可读标签：区分左右时带 L/R 前缀，如 `LCtrl+LAlt+V`。 */
    function bindingLabel(value) {
      const parts = []
      const strict = value.strictSides !== false
      const prefix = (mod) => {
        const side = value.sides?.[mod] ?? 'any'
        return strict === true && SIDES.has(side) === true ? SIDE_PREFIX[side] : ''
      }
      if (value.ctrl === true) parts.push(`${prefix('ctrl')}Ctrl`)
      if (value.alt === true) parts.push(`${prefix('alt')}Alt`)
      if (value.shift === true) parts.push(`${prefix('shift')}Shift`)
      if (value.meta === true) parts.push(`${prefix('meta')}${META_LABEL}`)
      parts.push(keyLabel(value.code))
      return parts.join('+')
    }

    function readBinding() {
      try {
        const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
        if (typeof raw === 'string' && raw.length > 0) {
          const stored = normalizeBinding(JSON.parse(raw))
          if (stored !== undefined) return stored
        }
      } catch {
        /* localStorage 不可用或内容坏了：用默认值，不影响按键 */
      }
      return DEFAULT_BINDING
    }

    let binding = readBinding()

    /**
     * 存下新绑定。返回：
     *   'invalid'      组合键不合法，什么都没改
     *   'ok'           已生效并写进 localStorage
     *   'unpersisted'  本次会话生效，但浏览器存不下（隐私模式/配额满）
     */
    function writeBinding(candidate) {
      const next = normalizeBinding(candidate)
      if (next === undefined) return 'invalid'
      binding = next
      try {
        globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next))
      } catch {
        return 'unpersisted'
      }
      return 'ok'
    }

    function resetBinding() {
      binding = DEFAULT_BINDING
      try {
        globalThis.localStorage?.removeItem(STORAGE_KEY)
      } catch {
        /* ignore */
      }
    }

    function isDefaultBinding(value) {
      return value.code === DEFAULT_BINDING.code
        && value.ctrl === DEFAULT_BINDING.ctrl
        && value.alt === DEFAULT_BINDING.alt
        && value.shift === DEFAULT_BINDING.shift
        && value.meta === DEFAULT_BINDING.meta
        && value.strictSides === DEFAULT_BINDING.strictSides
        && MODIFIERS.every((mod) => (value.sides?.[mod] ?? 'any') === DEFAULT_BINDING.sides[mod])
    }

    /**
     * 事件是否正好是这个绑定（修饰键要完全一致，多按少按都不算）。
     * 区分左右时，绑了左 Ctrl 就必须是左 Ctrl：右键单独按着不算、两边都按着也不算，
     * 这样用户把另一侧留给别的程序时不会被误触发。
     */
    function matchesBinding(event, value, held = heldMods) {
      if (event.code !== value.code) return false
      if ((event.altKey === true) !== value.alt) return false
      if ((event.ctrlKey === true) !== value.ctrl) return false
      if ((event.metaKey === true) !== value.meta) return false
      if ((event.shiftKey === true) !== value.shift) return false
      if (value.strictSides === false) return true
      for (const mod of MODIFIERS) {
        if (value[mod] !== true) continue
        const side = value.sides?.[mod] ?? 'any'
        if (side === 'left' && (held?.[mod]?.left !== true || held?.[mod]?.right === true)) return false
        if (side === 'right' && (held?.[mod]?.right !== true || held?.[mod]?.left === true)) return false
      }
      return true
    }

    // 设置面板正在录键时，插件自己不能抢这次按键。
    // 用"谁在录"而不是布尔量：两张卡（或卡片隐藏未卸载）不会互相把状态改回去。
    let captureOwner = null

    function labelOf(node) {
      if (node === undefined || node === null || typeof node.getAttribute !== 'function') return ''
      return node.getAttribute('aria-label') ?? ''
    }

    /** 当前语音输入行的 DOM 与阶段（'recording' | 'transcribing' | 'feedback' | ...）。 */
    function activity() {
      const row = document.querySelector('[data-voice-activity]')
      if (row === null) return { row: undefined, phase: undefined }
      return { row, phase: row.getAttribute('data-voice-activity') ?? undefined }
    }

    /** 在某一行里按 label 找按钮。 */
    function buttonIn(scope, labels) {
      if (scope === undefined) return undefined
      for (const button of scope.querySelectorAll('button')) {
        if (button.disabled === true) continue
        if (has(labels, labelOf(button))) return button
      }
      return undefined
    }

    /** 行里所有可点的按钮（撤销 disabled）。 */
    function enabledButtons(scope) {
      if (scope === undefined) return []
      return Array.from(scope.querySelectorAll('button')).filter((button) => button.disabled !== true)
    }

    /**
     * 兜底：行里的麦克风按钮用的不是我们认识的 label（别的语言、改过文案），
     * 那就取除"取消/丢弃"之外的可点按钮。只剩取消时返回 undefined —— 绝不点 ×。
     * 取消/丢弃永远是行里第一个按钮，所以位置 0 也一起跳过；
     * 带 aria-haspopup 的是弹菜单的，同样跳过。
     */
    function fallbackRetry(row) {
      const buttons = enabledButtons(row)
      for (let index = 0; index < buttons.length; index += 1) {
        const button = buttons[index]
        if (index === 0) continue
        const label = labelOf(button)
        if (has(CANCEL_LABELS, label) || has(DISCARD_LABELS, label)) continue
        if (button.getAttribute('aria-haspopup') !== null) continue
        return button
      }
      return undefined
    }

    /**
     * 收起态（没有展开行时）的那个麦克风按钮。
     * 先认 label；label 不认识（别的语言）就按结构兜底：触发器里第一个可点的按钮。
     */
    function collapsedButton() {
      const anchors = Array.from(document.querySelectorAll('span[class*="triggerAnchor"]'))
      for (const anchor of anchors) {
        const button = anchor.querySelector('button')
        if (button === undefined || button === null || button.disabled === true) continue
        const label = labelOf(button)
        if (has(START_LABELS, label)) return { button, action: 'start' }
        if (has(SETUP_LABELS, label)) return { button, action: 'setup' }
      }
      for (const anchor of anchors) {
        const button = anchor.querySelector('button')
        if (button === undefined || button === null || button.disabled === true) continue
        return { button, action: 'start:fallback' }
      }
      return undefined
    }

    /**
     * 决定这一下快捷键该点谁；action 只用于调试输出。
     *
     * 只要语音行开着，快捷键永远优先"接着用"：
     *   录音中     → ■ 停止并识别
     *   识别中     → 不点（防止把结果扔掉）
     *   其它(feedback/未识别到语音/识别失败) → 行里的"重新录音"麦克风，直接开始下一次
     * 行没开时才去点收起态的那个麦克风。
     */
    function findTarget() {
      const { row, phase } = activity()
      if (phase === RECORDING) {
        const stop = buttonIn(row, STOP_LABELS)
        if (stop !== undefined) return { button: stop, action: 'stop' }
        // label 不认识：停止键是行里最后一个按钮（× 在最前），行里只有一个按钮时不猜
        const buttons = enabledButtons(row)
        if (buttons.length > 1) return { button: buttons[buttons.length - 1], action: 'stop:fallback' }
        return undefined
      }
      // 识别已经开始：别动它，否则会把这次的识别结果扔掉
      if (phase !== undefined && BUSY.has(phase)) return { button: undefined, action: `wait:${phase}` }
      // 行还开着（feedback 等）：行里的麦克风就是"重新录音"，点了直接开始下一轮
      if (phase !== undefined) {
        const retry = buttonIn(row, RETRY_LABELS) ?? buttonIn(row, START_LABELS) ?? fallbackRetry(row)
        if (retry !== undefined) return { button: retry, action: `retry:${phase}` }
      }
      return collapsedButton()
    }

    /**
     * Esc 要点的"关闭"按钮：先找 × (取消)，再把"丢弃识别文字"也算上。
     *
     * 必须由这里点：voice-input 自己的 Esc 只在 current.current 存在时生效，
     * 而"未识别到语音"(feedback) 阶段 current 已经被清空，它压根不响应，
     * 于是那个 × 只能拿鼠标点。这里在行开着时补上这一下。
     * 行没开着时返回 undefined，Esc 照常交给应用（Esc-Esc 停止生成不受影响）。
     */
    function findDismissButton() {
      const { row, phase } = activity()
      if (row === undefined || phase === undefined) return undefined
      const known = buttonIn(row, CANCEL_LABELS) ?? buttonIn(row, DISCARD_LABELS)
      if (known !== undefined) return { button: known, action: `dismiss:${phase}` }
      // label 不认识（别的语言）：× 永远是行里第一个按钮，但绝不能误把麦克风/停止键当关闭键
      const buttons = enabledButtons(row)
      if (buttons.length === 0) return undefined
      const first = buttons[0]
      const label = labelOf(first)
      const isMicrophone = has(START_LABELS, label) || has(STOP_LABELS, label)
        || has(RETRY_LABELS, label) || has(SETUP_LABELS, label)
      if (isMicrophone === true) return undefined
      return { button: first, action: `dismiss:fallback:${phase}` }
    }

    function debugTarget(target) {
      try {
        const { row, phase } = activity()
        const buttons = row === undefined ? [] : enabledButtons(row)
        return [
          `phase=${String(phase)}`,
          `action=${target.action}`,
          `target=${labelOf(target.button)}`,
          `rowButtons=[${buttons.map(labelOf).join(' | ')}]`,
        ].join(' ')
      } catch (failure) {
        return `debug failed: ${String(failure?.message ?? failure)}`
      }
    }

    function pressButton(button) {
      // 按钮的 onMouseDown 里有 preventDefault()，只发 click 不一定能触发 React 的
      // onClick，所以按下、抬起、点击整套都补上。
      const bubble = { bubbles: true, cancelable: true, button: 0 }
      button.dispatchEvent(new MouseEvent('pointerdown', bubble))
      button.dispatchEvent(new MouseEvent('mousedown', bubble))
      button.dispatchEvent(new MouseEvent('pointerup', bubble))
      button.dispatchEvent(new MouseEvent('mouseup', bubble))
      button.dispatchEvent(new MouseEvent('click', bubble))
    }

    // 只用主题 token，不写死颜色：换主题/明暗切换时跟着走。
    // 尺寸对齐 DSH 设置页的既有行（标题 14/22，正文 13/20，控件高 32）。
    const CARD_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
      padding: 0,
    }
    const HEAD_STYLE = {
      alignItems: 'center',
      display: 'flex',
      flexWrap: 'wrap',
      gap: 8,
    }
    const TITLE_STYLE = {
      color: 'var(--dsw-alias-label-primary)',
      fontSize: 14,
      fontWeight: 500,
      lineHeight: '22px',
    }
    const KEY_STYLE = {
      background: 'var(--dsw-alias-bg-layer-2)',
      border: '1px solid var(--dsw-alias-border-l2)',
      borderRadius: 'var(--dsw-radius-md, 8px)',
      color: 'var(--dsw-alias-label-primary)',
      fontFamily: 'var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
      fontSize: 12,
      padding: '2px 6px',
    }
    const DESC_STYLE = {
      color: 'var(--dsw-alias-label-secondary)',
      fontSize: 13,
      lineHeight: '20px',
      margin: 0,
    }
    const ROW_STYLE = {
      alignItems: 'center',
      display: 'flex',
      flexWrap: 'wrap',
      gap: 8,
    }
    const BUTTON_STYLE = {
      appearance: 'none',
      background: 'var(--dsw-alias-bg-layer-2)',
      border: '1px solid var(--dsw-alias-border-l2)',
      borderRadius: 'var(--dsw-radius-md, 8px)',
      color: 'var(--dsw-alias-label-primary)',
      cursor: 'pointer',
      font: 'inherit',
      fontSize: 13,
      lineHeight: '20px',
      minHeight: 32,
      padding: '5px 12px',
    }
    const SECONDARY_BUTTON_STYLE = {
      ...BUTTON_STYLE,
      background: 'transparent',
      border: '1px solid transparent',
      color: 'var(--dsw-alias-label-secondary)',
    }
    const ERROR_STYLE = {
      color: 'var(--dsw-alias-state-error-primary)',
      fontSize: 12,
      lineHeight: '18px',
      margin: 0,
    }
    const HINT_STYLE = {
      color: 'var(--dsw-alias-label-secondary)',
      fontSize: 12,
      lineHeight: '18px',
      margin: 0,
    }
    const STRICT_ROW_STYLE = {
      alignItems: 'center',
      display: 'flex',
      gap: 6,
      margin: 0,
    }
    // 内联样式写不了 :hover / :focus-visible，这里补一条最小规则（类名带插件前缀）
    const CARD_CSS = `
.dsh-voice-shortcut-btn:hover { background: var(--dsw-alias-interactive-bg-hover) }
.dsh-voice-shortcut-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}`

    /** 给控制对象/测试用的深拷贝：不要把手里的状态对象递出去被外部改掉。 */
    function snapshotMods() {
      const copy = {}
      for (const mod of MODIFIERS) copy[mod] = { ...heldMods[mod] }
      return copy
    }

    function apply(ctx) {
      globalThis.__VOICE_SHORTCUT__ = {
        loaded: true,
        phase: 'apply',
        binding: () => ({ ...binding }),
        label: () => bindingLabel(binding),
        setBinding: (candidate) => writeBinding(candidate),
        classifyCapture: (event, held) => classifyCapture(event, held ?? snapshotMods()),
        modState: () => snapshotMods(),
        resetBinding,
      }

      // 文案：拿不到 locale 就用内置中文。注册放进 ctx.inject(['locale']) 的 effect 里：
      // 1) LocaleRuntime 对同一个 (ns, locale) 重复注册会抛错，HMR 重载时必须先撤旧字典；
      // 2) locale 服务可能晚于本插件 apply，用 inject 等它出现，而不是 ctx.get 只试一次。
      let bound
      const t = (key) => (bound === undefined ? TEXT.zh[key] ?? key : bound(key))
      if (typeof ctx.inject === 'function') {
        try {
          ctx.inject(['locale'], (scoped) => {
            const locale = scoped?.locale
            if (locale === undefined || typeof locale.register !== 'function' || typeof locale.bind !== 'function') return undefined
            const dispose = locale.register(NS, TEXT)
            bound = locale.bind(NS)
            return () => {
              bound = undefined
              if (typeof dispose === 'function') dispose()
            }
          })
        } catch (failure) {
          if (debug === true) console.warn('[voice-shortcut] locale unavailable, using built-in text', String(failure))
        }
      }

      /** 设置卡片：显示当前按键，支持"按一下新组合键"和"恢复默认"。 */
      function ShortcutCard() {
        const [current, setCurrent] = React.useState(binding)
        const [recording, setRecording] = React.useState(false)
        const [error, setError] = React.useState('')
        const owner = React.useRef(Symbol('voice-shortcut-capture'))
        const cardRef = React.useRef(null)
        const changeRef = React.useRef(null)

        const focusChangeButton = () => {
          const node = changeRef.current
          if (node !== null && typeof node?.focus === 'function') node.focus()
        }
        const stopRecording = () => {
          setRecording(false)
          setError('')
          focusChangeButton()
        }

        React.useEffect(() => {
          if (recording !== true) return undefined
          captureOwner = owner.current

          const onCapture = (event) => {
            if (event.repeat === true) {
              event.preventDefault()
              event.stopPropagation()
              return
            }
            const decision = classifyCapture(event)
            if (decision.kind === 'ignore') return
            // Tab 不吞：让焦点能正常离开，否则就是键盘陷阱
            if (decision.kind === 'release') {
              setRecording(false)
              setError('')
              return
            }
            event.preventDefault()
            event.stopPropagation()
            if (decision.kind === 'escape') {
              stopRecording()
              return
            }
            if (decision.kind === 'error') {
              setError(t(decision.key))
              return
            }
            const result = writeBinding(decision.binding)
            if (result === 'invalid') {
              setError(t('needModifier'))
              return
            }
            setCurrent({ ...binding })
            setRecording(false)
            setError(result === 'unpersisted' ? t('saveFailed') : '')
            focusChangeButton()
          }

          // 点卡片外面 / 窗口失焦：取消录制，别让插件一直处于"让路"状态
          const onPointerDownAway = (event) => {
            const card = cardRef.current
            if (card !== null && typeof card?.contains === 'function' && card.contains(event.target) === true) return
            setRecording(false)
          }
          const onBlur = () => setRecording(false)

          window.addEventListener('keydown', onCapture, true)
          window.addEventListener('pointerdown', onPointerDownAway, true)
          window.addEventListener('blur', onBlur)
          return () => {
            if (captureOwner === owner.current) captureOwner = null
            window.removeEventListener('keydown', onCapture, true)
            window.removeEventListener('pointerdown', onPointerDownAway, true)
            window.removeEventListener('blur', onBlur)
          }
        }, [recording])

        const onReset = () => {
          resetBinding()
          setCurrent({ ...binding })
          setRecording(false)
          setError('')
          focusChangeButton()
        }

        // "区分左右"开关：关掉后这份绑定不再看左右，任一侧都算。
        const onToggleStrict = () => {
          const result = writeBinding({ ...binding, strictSides: current.strictSides === false })
          if (result === 'invalid') return
          setCurrent({ ...binding })
          setError(result === 'unpersisted' ? t('saveFailed') : '')
        }

        const statusId = 'dsh-voice-shortcut-status'
        const status = error.length > 0
          ? React.createElement('p', { id: statusId, role: 'alert', style: ERROR_STYLE }, error)
          : recording === true
            ? React.createElement('p', { id: statusId, role: 'status', 'aria-live': 'polite', style: HINT_STYLE }, t('captureHint'))
            : isDefaultBinding(current) === true
              ? React.createElement('p', { id: statusId, style: HINT_STYLE }, t('defaultLabel'))
              : null

        return React.createElement(
          'div',
          { ref: cardRef, style: CARD_STYLE },
          React.createElement(
            'div',
            { style: HEAD_STYLE },
            React.createElement('span', { style: TITLE_STYLE }, t('title')),
            React.createElement('code', { style: KEY_STYLE }, bindingLabel(current)),
          ),
          React.createElement('p', { style: DESC_STYLE }, t('description')),
          React.createElement(
            'div',
            { style: ROW_STYLE },
            React.createElement(
              'button',
              {
                ref: changeRef,
                type: 'button',
                className: 'dsh-voice-shortcut-btn',
                'aria-pressed': recording,
                'aria-describedby': statusId,
                onClick: () => {
                  if (recording === true) {
                    stopRecording()
                    return
                  }
                  setError('')
                  setRecording(true)
                },
                style: BUTTON_STYLE,
              },
              recording === true ? t('cancelRecording') : t('change'),
            ),
            isDefaultBinding(current) === true
              ? null
              : React.createElement(
                'button',
                { type: 'button', className: 'dsh-voice-shortcut-btn', onClick: onReset, style: SECONDARY_BUTTON_STYLE },
                t('reset'),
              ),
          ),
          React.createElement(
            'label',
            { style: STRICT_ROW_STYLE },
            React.createElement('input', {
              type: 'checkbox',
              checked: current.strictSides !== false,
              onChange: onToggleStrict,
              'aria-describedby': statusId,
            }),
            React.createElement('span', { style: HINT_STYLE }, t('strictLabel')),
          ),
          status,
          React.createElement('style', null, CARD_CSS),
        )
      }

      // 插件设置卡片：侧栏 Plugins 面板 → 本插件详情页的配置区（key 用包名，和 dshmarket 一致）。
      const settingsEntry = () => ({ name: 'plugins.bundle.config', key: 'dsh-voice-shortcut', locale: NS, inject: () => ({}) })
      try {
        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(settingsEntry(), (ownerProps = {}) => {
            if (ownerProps.view === 'summary') return null
            return React.createElement(ShortcutCard)
          }),
        )
      } catch (failure) {
        if (debug === true) console.warn('[voice-shortcut] plugins.bundle.config slot unavailable', String(failure))
      }

      const press = (target) => {
        // 先记日志再点：日志本身出问题也不能把主流程带崩。
        if (debug === true) {
          try {
            console.log('[voice-shortcut]', target.action, '→', debugTarget(target))
          } catch (failure) {
            console.log('[voice-shortcut]', target.action, '(debug failed)', String(failure))
          }
        }
        pressButton(target.button)
      }

      const onKeydown = (event) => {
        // 先记录 Ctrl/Alt/Shift/Meta 各自的左右侧（这一行必须在任何 return 之前）：
        // 主快捷键、设置卡片录键都靠它判断按的是哪一边。
        trackModifier(event)
        // 设置面板正在录键：这一下按键归它，插件不许抢
        if (captureOwner !== null) return
        if (event.isComposing === true || event.repeat === true) return

        // Esc：语音行开着就把它关掉（点那个 ×），免得"未识别到语音"让人只能去够鼠标。
        // 只在真的按到 × 时才吞掉事件，其它情况一律放行给应用。
        if (event.code === 'Escape' || event.key === 'Escape') {
          if (event.altKey === true || event.ctrlKey === true || event.metaKey === true || event.shiftKey === true) return
          const dismiss = findDismissButton()
          if (dismiss === undefined) return
          event.preventDefault()
          event.stopPropagation()
          press(dismiss)
          return
        }

        const current = binding
        if (matchesBinding(event, current) !== true) return

        const target = findTarget()
        if (target === undefined) {
          if (debug === true) console.warn('[voice-shortcut]', bindingLabel(current), ': no voice button to press')
          return
        }
        // 识别中：吞掉按键但什么都不点，避免手快把识别取消
        event.preventDefault()
        event.stopPropagation()
        if (target.button === undefined) {
          if (debug === true) console.log('[voice-shortcut]', bindingLabel(current), ': waiting', target.action)
          return
        }
        press(target)
      }

      const onKeyup = (event) => trackModifier(event)
      // 窗口失焦时收不到 keyup：不清掉的话会把修饰键一直当成"按着"
      const onWindowBlur = () => resetMods()

      window.addEventListener('keydown', onKeydown, true)
      window.addEventListener('keyup', onKeyup, true)
      window.addEventListener('blur', onWindowBlur)
      return () => {
        window.removeEventListener('keydown', onKeydown, true)
        window.removeEventListener('keyup', onKeyup, true)
        window.removeEventListener('blur', onWindowBlur)
        resetMods()
      }
    }

    // 只依赖 slots：locale 用 ctx.get('locale') 取，取不到就退回内置中文。
    return { inject: ['slots'], apply }
  },
})
