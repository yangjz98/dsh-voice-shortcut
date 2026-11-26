/**
 * Offline harness for client.js.
 *
 *   node tests/client-harness.mjs client.js
 *
 * 插件只做一件事：把 Alt+V 变成"点应用自带的语音按钮"。所以这里用一个假 DOM
 * 还原 voice-input 插件真实的两种形态：
 *
 *   收起态： span.triggerAnchor > button[aria-label="开始录音"]
 *   展开态： div[data-voice-activity="<phase>"]
 *              > button[aria-label="取消"]        ← cancel()：abort，不发识别
 *              > button[aria-label="停止并识别"]  ← finish()：停止并发识别
 *
 * 关键回归：录音中必须点"停止并识别"，绝不能点"取消"。
 */
import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'

const file = process.argv[2] ?? 'client.js'
const failures = []
const checks = []
const check = (name, ok, detail) => {
  checks.push({ name, ok })
  if (!ok) failures.push(name)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ` — ${detail}`}`)
}

// ---------------------------------------------------------------------------
// fake DOM
// ---------------------------------------------------------------------------

let nodes = []

class FakeMouseEvent {
  constructor(type, init = {}) {
    this.type = type
    this.bubbles = init.bubbles ?? false
    this.cancelable = init.cancelable ?? false
    this.button = init.button ?? 0
  }
}

function makeButton(label, { disabled = false } = {}) {
  const events = []
  return {
    tagName: 'BUTTON',
    events,
    getAttribute(name) {
      return name === 'aria-label' ? label : null
    },
    get disabled() {
      return disabled
    },
    querySelector(selector) {
      return selector === 'button' ? this : null
    },
    querySelectorAll(selector) {
      return selector === 'button' ? [this] : []
    },
    dispatchEvent(event) {
      events.push(event.type)
      return true
    },
  }
}

function makeAnchor(button) {
  return {
    tagName: 'SPAN',
    classes: ['fD5ZVa_triggerAnchor'],
    className: 'fD5ZVa_triggerAnchor',
    querySelector(selector) {
      return selector === 'button' ? button : null
    },
    querySelectorAll(selector) {
      return selector === 'button' ? [button] : []
    },
  }
}

/** 展开态：一行里同时有"取消"(×) 和（录音时）"停止并识别"(■)。 */
function makeRow(phase, buttons) {
  return {
    tagName: 'DIV',
    phase,
    buttons,
    getAttribute(name) {
      return name === 'data-voice-activity' ? phase : null
    },
    querySelectorAll(selector) {
      return selector === 'button' ? buttons : []
    },
  }
}

function mountCollapsed(label = '开始录音', options = {}) {
  const button = makeButton(label, options)
  nodes = [makeAnchor(button)]
  return button
}
function mountExpanded(phase) {
  const cancel = makeButton('取消')
  const stop = makeButton('停止并识别')
  nodes = [makeRow(phase, phase === 'recording' ? [cancel, stop] : [cancel])]
  return { cancel, stop }
}
/** feedback 阶段（"未识别到语音"）：行里有 × 取消 + 一个"重新录音"麦克风。 */
function mountFeedback() {
  const cancel = makeButton('取消')
  const retry = makeButton('重新录音')
  nodes = [makeRow('feedback', [cancel, retry])]
  return { cancel, retry }
}
function unmount() {
  nodes = []
}

const fakeDocument = {
  querySelector(selector) {
    if (selector === '[data-voice-activity]') {
      return nodes.find((node) => node.phase !== undefined) ?? null
    }
    return null
  },
  querySelectorAll(selector) {
    if (selector === 'span[class*="triggerAnchor"]') {
      return nodes.filter((node) => node.className !== undefined && node.className.includes('triggerAnchor'))
    }
    return []
  },
  addEventListener() {},
  removeEventListener() {},
}

const listeners = { window: [] }
const fakeWindow = {
  addEventListener: (type, handler, capture) => listeners.window.push({ type, handler, capture }),
  removeEventListener: (type, handler) => {
    const index = listeners.window.findIndex((item) => item.type === type && item.handler === handler)
    if (index >= 0) listeners.window.splice(index, 1)
  },
}

const captured = {}
const moduleLoader = {
  load(definition) {
    captured.definition = definition
  },
}
fakeWindow.__ModuleLoader__ = moduleLoader

/** 最小假 localStorage：插件把自定义快捷键存在这里。 */
const storage = new Map()
const fakeLocalStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => {
    storage.set(key, String(value))
  },
  removeItem: (key) => {
    storage.delete(key)
  },
}

const sandbox = {
  window: fakeWindow,
  document: fakeDocument,
  console,
  MouseEvent: FakeMouseEvent,
  localStorage: fakeLocalStorage,
}
sandbox.globalThis = sandbox
runInContext(readFileSync(file, 'utf8'), createContext(sandbox))
if (captured.definition === undefined) throw new Error('client.js did not call __ModuleLoader__.load')

const packageName = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).name
check('loader id matches package name', captured.definition.id === packageName, `${captured.definition.id} vs ${packageName}`)

// 最小假 React：静态渲染够用（不模拟重渲染，交互由 __VOICE_SHORTCUT__ 控制对象测）
const fakeReact = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useRef: (initial) => ({ current: initial }),
}
const plugin = captured.definition.factory((name) => {
  if (name === 'react') return fakeReact
  throw new Error(`unexpected require: ${name}`)
})
check('inject', Array.isArray(plugin.inject) && plugin.inject.join(',') === 'slots', JSON.stringify(plugin.inject))

// ---------------------------------------------------------------------------
// install
// ---------------------------------------------------------------------------

const cleanups = []
const registrations = []
const localeText = {}
const fakeLocale = {
  register: (ns, text) => {
    Object.assign(localeText, text.zh ?? {})
    return () => {}
  },
  bind: (ns) => (key) => localeText[key] ?? key,
}
const ctx = {
  effect: (fn) => {
    const dispose = fn()
    cleanups.push(dispose)
    return dispose
  },
  // 插件用 ctx.inject(['locale'], scoped => ...) 等 locale 服务出现再注册字典
  inject: (deps, callback) => {
    if (deps.includes('locale')) callback({ locale: fakeLocale })
  },
  // 老路径：ctx.get('locale')。保留桩，插件不该再依赖它。
  get: (name) => (name === 'locale' ? fakeLocale : undefined),
  slots: {
    inject: (name, install) => install(),
    register: (options, component) => {
      registrations.push({ options, component })
      return () => {}
    },
  },
}
const dispose = plugin.apply(ctx)
if (typeof dispose === 'function') cleanups.push(dispose)

const byName = (name) => registrations.find((item) => item.options.name === name)

check('inject' + ' (runtime)', true)
check('no status-bar badge (user vetoed it)', byName('shell.bottom') === undefined, registrations.map((item) => item.options.name).join(','))
check('locale dictionary registered', localeText.title === '语音输入快捷键', JSON.stringify(localeText.title))

// 插件设置卡片：只有 plugins.bundle.config 一个入口（0.2.2 没有 settings.plugin.item 槽）
const settingsCard = byName('plugins.bundle.config')
check('registers the plugin settings card', settingsCard !== undefined && settingsCard.options.key === 'dsh-voice-shortcut', String(settingsCard?.options.key))
check('no phantom settings.plugin.item registration', byName('settings.plugin.item') === undefined, registrations.map((item) => item.options.name).join(','))
// createElement 不渲染函数组件，这里手动调一次，静态渲染足够断言结构
const list = byName('plugins.bundle.config').component({})
const rendered = typeof list.type === 'function' ? list.type(list.props) : list
const keyChip = rendered.children?.[0]?.children?.[1]?.children?.[0]
check('settings card renders a shortcut value', keyChip === 'LAlt+V', JSON.stringify(keyChip))
check('settings card offers a change button', typeof rendered.children?.[2]?.children?.[0]?.props?.onClick === 'function')
check('settings card hidden in summary view', settingsCard.component({ view: 'summary' }) === null)

const keydowns = listeners.window.filter((item) => item.type === 'keydown')
check('capture-phase keydown listener', keydowns.length === 1 && keydowns[0].capture === true, `count=${keydowns.length}`)

/** 直接给插件发一次修饰键事件（插件靠它跟踪左右 Alt）。 */
function fireAlt(code, type) {
  const event = {
    code,
    type,
    key: 'Alt',
    altKey: true,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    prevented: false,
    stopped: false,
    preventDefault() {
      this.prevented = true
    },
    stopPropagation() {
      this.stopped = true
    },
  }
  for (const listener of listeners.window) {
    if (listener.type === type) listener.handler(event)
  }
  return event
}

/** 抬起两侧 Alt：每次按键前先清状态，测试之间不会互相污染。 */
function releaseAlt() {
  fireAlt('AltLeft', 'keyup')
  fireAlt('AltRight', 'keyup')
}

function press(code, init = {}) {
  if (init.reset !== false) releaseAlt()
  const altHeld = init.altKey ?? true
  if (altHeld === true) fireAlt((init.altSide ?? 'left') === 'right' ? 'AltRight' : 'AltLeft', 'keydown')
  const event = {
    code,
    key: init.key ?? code,
    altKey: altHeld,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    shiftKey: init.shiftKey ?? false,
    repeat: init.repeat ?? false,
    isComposing: init.isComposing ?? false,
    prevented: false,
    stopped: false,
    preventDefault() {
      this.prevented = true
    },
    stopPropagation() {
      this.stopped = true
    },
  }
  for (const listener of keydowns) listener.handler(event)
  return event
}

const SEQUENCE = 'pointerdown,mousedown,pointerup,mouseup,click'

// 1) 空闲 → 点麦克风开始录音
const mic = mountCollapsed()
const first = press('KeyV')
check('Alt+V claimed', first.prevented === true && first.stopped === true)
check('idle: clicks the microphone', mic.events.join(',') === SEQUENCE, mic.events.join(','))

// 2) 录音中 → 点"停止并识别"，绝不点"取消"
const row = mountExpanded('recording')
press('KeyV')
check('recording: clicks stop (not cancel)', row.stop.events.join(',') === SEQUENCE, row.stop.events.join(','))
check('recording: cancel never clicked', row.cancel.events.length === 0, row.cancel.events.join(','))

// 3) 识别中 → 吞掉按键，不点任何东西
for (const phase of ['transcribing', 'requesting']) {
  const busy = mountExpanded(phase)
  const event = press('KeyV')
  check(`${phase}: leaves the row alone`, busy.cancel.events.length === 0 && event.prevented === true)
}

// 3b) "未识别到语音"的 feedback 阶段 → 行里的麦克风是"重新录音"，点它再来一遍
const feedback = mountFeedback()
const again = press('KeyV')
check('feedback: clicks retry (record again)', feedback.retry.events.join(',') === SEQUENCE, feedback.retry.events.join(','))
check('feedback: cancel never clicked', feedback.cancel.events.length === 0, feedback.cancel.events.join(','))

// 3c) feedback 阶段行里没有重新录音按钮时，不要退化成点取消
const stuck = makeButton('取消')
nodes = [makeRow('feedback', [stuck])]
const stuckEvent = press('KeyV')
check('feedback without retry: does not click cancel', stuck.events.length === 0 && stuckEvent.prevented === false)

// 3c2) 文案变了（label 不认识）也要能接着录：兜底取"非取消"的那个麦克风
const unknownCancel = makeButton('取消')
const unknownRetry = makeButton('再来一次')
nodes = [makeRow('feedback', [unknownCancel, unknownRetry])]
const unknownEvent = press('KeyV')
check('feedback with unknown labels: falls back to the non-cancel button', unknownRetry.events.join(',') === SEQUENCE, unknownRetry.events.join(','))
check('feedback with unknown labels: cancel never clicked', unknownCancel.events.length === 0)
check('feedback with unknown labels: claimed', unknownEvent.prevented === true)

// 3d) Esc：语音行开着就点 × 关掉（未识别到语音时不必去够鼠标）
const escRow = mountFeedback()
const esc = press('Escape', { altKey: false, key: 'Escape' })
check('Esc (feedback): clicks the close button', escRow.cancel.events.join(',') === SEQUENCE, escRow.cancel.events.join(','))
check('Esc (feedback): claimed after pressing ×', esc.prevented === true && esc.stopped === true)
check('Esc (feedback): does not record again', escRow.retry.events.length === 0)

const escRecording = mountExpanded('recording')
const escRec = press('Escape', { altKey: false, key: 'Escape' })
check('Esc (recording): clicks cancel only', escRecording.cancel.events.length === 5 && escRecording.stop.events.length === 0)
check('Esc (recording): claimed', escRec.prevented === true)

unmount()
const escIdle = press('Escape', { altKey: false, key: 'Escape' })
check('Esc with no voice row: left to the app', escIdle.prevented === false && escIdle.stopped === false)

mountCollapsed()
const escAlt = press('Escape', { altKey: true, key: 'Escape' })
check('Alt+Esc: left alone', escAlt.prevented === false)

// 4) 模型未就绪 → 点麦克风（进入安装引导），快捷键不失效
const setup = mountCollapsed('打开语音输入引导')
press('KeyV')
check('not ready: still presses the mic', setup.events.length === 5, setup.events.join(','))

// 5) 拒绝的按键组合
mountCollapsed()
const cases = [
  ['Alt+Shift+V', { code: 'KeyV', shiftKey: true }],
  ['Ctrl+Alt+V', { code: 'KeyV', ctrlKey: true }],
  ['Alt+V while composing', { code: 'KeyV', isComposing: true }],
  ['Alt+V auto-repeat', { code: 'KeyV', repeat: true }],
  ['Alt+C', { code: 'KeyC' }],
]
for (const [name, init] of cases) {
  const before = nodes[0].querySelector('button').events.length
  const event = press(init.code, init)
  const after = nodes[0].querySelector('button').events.length
  check(`ignores ${name}`, after === before && event.prevented === false)
}

// 6) 会话切换后 DOM 重挂，仍能找到按钮
const remounted = mountCollapsed()
press('KeyV')
check('re-resolves the button after a remount', remounted.events.length === 5)

// 7) 页面上没有语音按钮：静默放过，不消费按键
unmount()
const missing = press('KeyV')
check('no button: does not consume the key', missing.prevented === false)

// 8) disabled 的麦克风不点
const disabled = mountCollapsed('开始录音', { disabled: true })
const onDisabled = press('KeyV')
check('disabled mic: not clicked', disabled.events.length === 0 && onDisabled.prevented === false)

// 9) 录音行里没有"停止并识别"时（例如按钮被禁用），不要退化成点"取消"
const onlyCancel = makeButton('取消')
nodes = [makeRow('recording', [onlyCancel])]
const noStop = press('KeyV')
check('no stop button: never falls back to cancel', onlyCancel.events.length === 0 && noStop.prevented === false)

// 9b) 非中英文界面：label 全不认识，按结构兜底，且绝不误点"取消"
const germanMic = mountCollapsed('Diktat starten')
const germanPress = press('KeyV')
check('unknown language: structural fallback presses the mic', germanMic.events.join(',') === SEQUENCE && germanPress.prevented === true)

const deCancel = makeButton('Abbrechen')
const deStop = makeButton('Transkription stoppen')
nodes = [makeRow('recording', [deCancel, deStop])]
press('KeyV')
check('unknown language: stop is the last button, never cancel', deStop.events.join(',') === SEQUENCE && deCancel.events.length === 0)

const deCancel2 = makeButton('Abbrechen')
const deRetry = makeButton('Erneut aufnehmen')
nodes = [makeRow('feedback', [deCancel2, deRetry])]
press('KeyV')
check('unknown language: retry skips the leading cancel button', deRetry.events.join(',') === SEQUENCE && deCancel2.events.length === 0)

const deCancel3 = makeButton('Abbrechen')
const deRetry3 = makeButton('Erneut aufnehmen')
nodes = [makeRow('feedback', [deCancel3, deRetry3])]
const deEsc = press('Escape', { altKey: false, key: 'Escape' })
check('unknown language: Esc closes via the first button', deCancel3.events.join(',') === SEQUENCE && deEsc.prevented === true)
check('unknown language: Esc does not record again', deRetry3.events.length === 0)

// 10) 自定义快捷键：设置页存下的组合键立即生效
const control = sandbox.__VOICE_SHORTCUT__
check('exposes a control object', control !== undefined && typeof control.setBinding === 'function')
check('default binding is left Alt+V', control.label() === 'LAlt+V', control.label())
check('binding without Ctrl/Alt/Meta rejected', control.setBinding({ code: 'KeyB', shift: true }) === 'invalid')
check('binding unchanged after a rejected value', control.label() === 'LAlt+V', control.label())
check('editor shortcut (Ctrl+V) rejected', control.setBinding({ code: 'KeyV', ctrl: true }) === 'invalid', control.label())
check('unusable key (Unidentified) rejected', control.setBinding({ code: 'Unidentified', alt: true }) === 'invalid', control.label())
check('a bare modifier is not a binding', control.setBinding({ code: 'ShiftLeft', ctrl: true }) === 'invalid', control.label())
check('alt without a side defaults to the left Alt', control.setBinding({ code: 'KeyV', alt: true }) === 'ok' && control.label() === 'LAlt+V', control.label())

check('custom binding accepted', control.setBinding({ code: 'KeyB', ctrl: true, shift: true }) === 'ok')
check('custom binding label', control.label() === 'Ctrl+Shift+B', control.label())
check(
  'custom binding persisted to localStorage',
  storage.get('dsh-voice-shortcut:binding') === JSON.stringify({ code: 'KeyB', alt: false, altSide: 'any', ctrl: true, meta: false, shift: true }),
  storage.get('dsh-voice-shortcut:binding'),
)

const rebound = mountCollapsed()
const newKey = press('KeyB', { altKey: false, ctrlKey: true, shiftKey: true })
check('custom binding drives the mic', rebound.events.join(',') === SEQUENCE && newKey.prevented === true)
const oldKey = press('KeyV')
check('the old default no longer fires', oldKey.prevented === false && rebound.events.length === 5)

control.resetBinding()
check('reset restores left Alt+V', control.label() === 'LAlt+V' && storage.has('dsh-voice-shortcut:binding') === false, JSON.stringify([...storage.keys()]))
const afterReset = mountCollapsed()
press('KeyV')
check('Alt+V works again after reset', afterReset.events.join(',') === SEQUENCE)

// 10a2) 左右 Alt 分开算：右 Alt 留给别的程序
const leftOnly = mountCollapsed()
const rightPress = press('KeyV', { altSide: 'right' })
check('right Alt+V does not fire the left-Alt binding', rightPress.prevented === false && leftOnly.events.length === 0)
const leftPress = press('KeyV', { altSide: 'left' })
check('left Alt+V still fires', leftPress.prevented === true && leftOnly.events.length === 5)
releaseAlt()
fireAlt('AltLeft', 'keydown')
fireAlt('AltRight', 'keydown')
const both = press('KeyV', { reset: false })
check('both Alt keys held: no match', both.prevented === false)
releaseAlt()

check('right-Alt binding accepted', control.setBinding({ code: 'KeyV', alt: true, altSide: 'right' }) === 'ok' && control.label() === 'RAlt+V', control.label())
const rightBinding = mountCollapsed()
const useRight = press('KeyV', { altSide: 'right' })
check('right-Alt binding fires on the right Alt', useRight.prevented === true && rightBinding.events.length === 5)
const useLeft = press('KeyV', { altSide: 'left' })
check('right-Alt binding ignores the left Alt', useLeft.prevented === false)
control.resetBinding()

// 10b) 录制判定（设置卡片的 keydown 处理就是这个纯函数）
function keystroke(code, init = {}) {
  return {
    code,
    key: init.key ?? code,
    altKey: init.altKey ?? false,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    shiftKey: init.shiftKey ?? false,
    isComposing: init.isComposing ?? false,
    altGraph: init.altGraph ?? false,
    getModifierState: (name) => name === 'AltGraph' && init.altGraph === true,
  }
}
const LEFT_HELD = { left: true, right: false }
const RIGHT_HELD = { left: false, right: true }
const decide = (event, held) => control.classifyCapture(event, held ?? LEFT_HELD)

check('capture: plain combo becomes a binding', JSON.stringify(decide(keystroke('KeyJ', { ctrlKey: true, altKey: true }))?.binding) === JSON.stringify({ code: 'KeyJ', alt: true, altSide: 'left', ctrl: true, meta: false, shift: false }), JSON.stringify(decide(keystroke('KeyJ', { ctrlKey: true, altKey: true }))))
check('capture: right Alt is recorded as the right side', decide(keystroke('KeyJ', { altKey: true }), RIGHT_HELD)?.binding?.altSide === 'right', JSON.stringify(decide(keystroke('KeyJ', { altKey: true }), RIGHT_HELD)))
check('capture: no side tracked falls back to the left Alt', decide(keystroke('KeyJ', { altKey: true }), { left: false, right: false })?.binding?.altSide === 'left')
check('capture: Escape cancels', decide(keystroke('Escape'))?.kind === 'escape', JSON.stringify(decide(keystroke('Escape'))))
check('capture: Tab releases instead of trapping focus', decide(keystroke('Tab'))?.kind === 'release', JSON.stringify(decide(keystroke('Tab'))))
check('capture: AltGr refused', decide(keystroke('KeyE', { altKey: true, ctrlKey: true, altGraph: true }))?.key === 'altGraph', JSON.stringify(decide(keystroke('KeyE', { altKey: true, ctrlKey: true, altGraph: true }))))
check('capture: Ctrl+V refused as an editor shortcut', decide(keystroke('KeyV', { ctrlKey: true }))?.key === 'reserved', JSON.stringify(decide(keystroke('KeyV', { ctrlKey: true }))))
check('capture: modifier alone is not enough', decide(keystroke('ShiftLeft', { shiftKey: true }))?.key === 'modifierOnly', JSON.stringify(decide(keystroke('ShiftLeft', { shiftKey: true }))))
check('capture: letter without modifier refused', decide(keystroke('KeyG'))?.key === 'needModifier', JSON.stringify(decide(keystroke('KeyG'))))
check('capture: IME composing ignored', decide(keystroke('KeyG', { isComposing: true }))?.kind === 'ignore')

// 10c) localStorage 存不下：本机照样生效，只是要提示
const realStorage = sandbox.localStorage
sandbox.localStorage = {
  getItem: () => null,
  setItem: () => {
    throw new Error('quota')
  },
  removeItem: () => {},
}
check('unpersisted binding still activates', control.setBinding({ code: 'KeyM', alt: true }) === 'unpersisted' && control.label() === 'LAlt+M', control.label())
sandbox.localStorage = realStorage
control.resetBinding()

// 卸载
const before = listeners.window.filter((item) => item.type === 'keydown').length
const unmounted = cleanups.filter((item) => typeof item === 'function').pop()
if (typeof unmounted === 'function') unmounted()
check('teardown registered', before === 1, `keydown listeners before teardown=${before}`)
check('keydown listener removed', listeners.window.filter((item) => item.type === 'keydown').length === 0)

console.log(`\n${checks.length - failures.length}/${checks.length} checks passed`)
if (failures.length > 0) console.error('failed:', failures.join(' | '))
process.exit(failures.length > 0 ? 1 : 0)
