/**
 * dsh-voice-shortcut — 给应用自带的语音输入按钮加一个可自定义的键盘快捷键。
 *
 * 不自己录音、不自己识别：麦克风和"停止/取消"按钮都是 voice-input 插件渲染的，
 * 本插件只负责把按键变成"点那个按钮"。
 *
 *   默认 Alt+V（可在 设置 → 插件 → 语音快捷键 里改成任意组合键）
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
 * 改完立即生效，不用重启。设置入口在 设置 → 插件 → 语音快捷键。
 */
window.__ModuleLoader__.load({
  // 必须与 package.json 的 name 完全一致：客户端模块按包名注册，
  // 写成别的 id（例如旧的 @local/voice-shortcut）模块就永远不会被装载。
  id: 'dsh-voice-shortcut',
  factory(require) {
    const React = require('react')
    const NS = 'voice-shortcut'
    const debug = globalThis.__VOICE_SHORTCUT_DEBUG__ !== false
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

    const TEXT = {
      zh: {
        title: '语音输入快捷键',
        description: '在输入框里按一次开始录音，再按一次停止并识别。',
        change: '修改快捷键',
        press: '请按键…',
        reset: '恢复默认',
        captureHint: '请按下新的组合键（至少包含 Ctrl、Alt 或 ⌘），Esc 取消。',
        needModifier: '这个组合键不能用：至少要包含 Ctrl、Alt 或 ⌘，否则在输入框里打字会误触发。',
        modifierOnly: '只按修饰键不算，请再按一个字母、数字或功能键。',
        defaultLabel: '当前为默认按键',
      },
      en: {
        title: 'Voice input shortcut',
        description: 'Press once while focused in the composer to record, press again to stop and transcribe.',
        change: 'Change shortcut',
        press: 'Press keys…',
        reset: 'Reset to default',
        captureHint: 'Press the new combination (include Ctrl, Alt, or ⌘). Esc cancels.',
        needModifier: 'That combination cannot be used: include Ctrl, Alt, or ⌘, otherwise typing in the composer triggers it.',
        modifierOnly: 'Modifier keys alone are not enough; press a letter, digit, or function key too.',
        defaultLabel: 'Using the default shortcut',
      },
    }

    const has = (list, value) => list.includes(value)

    // -------------------------------------------------------------------------
    // 快捷键绑定：存 localStorage，改完立即生效（keydown 每次都读当前值）
    // -------------------------------------------------------------------------

    const STORAGE_KEY = 'dsh-voice-shortcut:binding'
    const DEFAULT_BINDING = { code: 'KeyV', alt: true, ctrl: false, meta: false, shift: false }
    const MODIFIER_CODES = new Set([
      'AltLeft', 'AltRight',
      'ControlLeft', 'ControlRight',
      'ShiftLeft', 'ShiftRight',
      'MetaLeft', 'MetaRight',
      'OSLeft', 'OSRight',
    ])

    /**
     * 校验并规范化一个绑定。要求至少一个非 Shift 的修饰键：
     * 光按 Ctrl/Alt/⌘ 加上任意键不会和"在输入框里打字"撞车，纯字母会。
     */
    function normalizeBinding(candidate) {
      if (candidate === undefined || candidate === null || typeof candidate !== 'object') return undefined
      const code = candidate.code
      if (typeof code !== 'string' || code.length === 0) return undefined
      const alt = candidate.alt === true
      const ctrl = candidate.ctrl === true
      const meta = candidate.meta === true
      const shift = candidate.shift === true
      if (alt !== true && ctrl !== true && meta !== true) return undefined
      return { code, alt, ctrl, meta, shift }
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

    function bindingLabel(binding) {
      const parts = []
      if (binding.ctrl === true) parts.push('Ctrl')
      if (binding.alt === true) parts.push('Alt')
      if (binding.shift === true) parts.push('Shift')
      if (binding.meta === true) parts.push('Meta')
      parts.push(keyLabel(binding.code))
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

    function writeBinding(candidate) {
      const next = normalizeBinding(candidate)
      if (next === undefined) return false
      binding = next
      try {
        globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next))
      } catch {
        /* 存不下也照样在本次会话生效 */
      }
      return true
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
        && value.alt === DEFAULT_BINDING.alt
        && value.ctrl === DEFAULT_BINDING.ctrl
        && value.meta === DEFAULT_BINDING.meta
        && value.shift === DEFAULT_BINDING.shift
    }

    /** 事件是否正好是这个绑定（修饰键要完全一致，多按少按都不算）。 */
    function matchesBinding(event, value) {
      if (event.code !== value.code) return false
      if ((event.altKey === true) !== value.alt) return false
      if ((event.ctrlKey === true) !== value.ctrl) return false
      if ((event.metaKey === true) !== value.meta) return false
      if ((event.shiftKey === true) !== value.shift) return false
      return true
    }

    // 设置面板正在录键时，插件自己不能抢这次按键
    let capturing = false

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
     * 兜底：行里的麦克风按钮用的不是我们认识的 label（比如另一种语言或改过文案），
     * 那就取除"取消/丢弃"之外的可点按钮。只剩取消时返回 undefined —— 绝不点 ×。
     * 也排除带 aria-haspopup 的按钮（那是弹菜单的，不是麦克风）。
     */
    function fallbackRetry(row) {
      for (const button of enabledButtons(row)) {
        const label = labelOf(button)
        if (has(CANCEL_LABELS, label) || has(DISCARD_LABELS, label)) continue
        if (button.getAttribute('aria-haspopup') !== null) continue
        return button
      }
      return undefined
    }

    /** 收起态（没有展开行时）的那个麦克风按钮。 */
    function collapsedButton() {
      for (const anchor of document.querySelectorAll('span[class*="triggerAnchor"]')) {
        const button = anchor.querySelector('button')
        if (button === undefined || button === null || button.disabled === true) continue
        const label = labelOf(button)
        if (has(START_LABELS, label)) return { button, action: 'start' }
        if (has(SETUP_LABELS, label)) return { button, action: 'setup' }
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
        return stop === undefined ? undefined : { button: stop, action: 'stop' }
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
      const dismiss = buttonIn(row, CANCEL_LABELS) ?? buttonIn(row, DISCARD_LABELS)
      return dismiss === undefined ? undefined : { button: dismiss, action: `dismiss:${phase}` }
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
    const CARD_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
      padding: '12px 0 4px',
    }
    const HEAD_STYLE = {
      alignItems: 'center',
      display: 'flex',
      flexWrap: 'wrap',
      gap: 8,
    }
    const TITLE_STYLE = {
      color: 'var(--dsw-alias-label-primary)',
      fontSize: 13,
      fontWeight: 500,
    }
    const KEY_STYLE = {
      background: 'var(--dsw-alias-bg-layer-2)',
      border: '1px solid var(--dsw-alias-border-l2)',
      borderRadius: 6,
      color: 'var(--dsw-alias-label-primary)',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: 12,
      padding: '2px 6px',
    }
    const DESC_STYLE = {
      color: 'var(--dsw-alias-label-tertiary)',
      fontSize: 12,
      lineHeight: 1.5,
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
      borderRadius: 6,
      color: 'var(--dsw-alias-label-primary)',
      cursor: 'pointer',
      font: 'inherit',
      fontSize: 12,
      padding: '4px 10px',
    }
    const ERROR_STYLE = {
      color: 'var(--dsw-alias-state-error-primary)',
      fontSize: 12,
      lineHeight: 1.5,
      margin: 0,
    }
    const HINT_STYLE = {
      color: 'var(--dsw-alias-label-secondary)',
      fontSize: 12,
      lineHeight: 1.5,
      margin: 0,
    }

    function apply(ctx) {
      globalThis.__VOICE_SHORTCUT__ = {
        loaded: true,
        phase: 'apply',
        binding: () => ({ ...binding }),
        label: () => bindingLabel(binding),
        setBinding: (candidate) => writeBinding(candidate),
        resetBinding,
      }

      // 文案：locale 服务在部分版本里形状不同，拿不到就退回内置中文，绝不因为文案失败。
      let t = (key) => TEXT.zh[key] ?? key
      try {
        const locale = ctx.get('locale')
        if (locale && typeof locale.register === 'function' && typeof locale.bind === 'function') {
          locale.register(NS, TEXT)
          const bound = locale.bind(NS)
          t = (key) => bound(key)
        }
      } catch (failure) {
        if (debug === true) console.warn('[voice-shortcut] locale unavailable, using built-in text', String(failure))
      }

      /** 设置卡片：显示当前按键，支持"按一下新组合键"和"恢复默认"。 */
      function ShortcutCard() {
        const [current, setCurrent] = React.useState(binding)
        const [recording, setRecording] = React.useState(false)
        const [error, setError] = React.useState('')

        React.useEffect(() => {
          if (recording !== true) return undefined
          capturing = true
          const onCapture = (event) => {
            if (event.isComposing === true || event.repeat === true) return
            // Esc 退出录制，别把 Esc 记成快捷键
            if (event.code === 'Escape' || event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              setRecording(false)
              setError('')
              return
            }
            // 还在按修饰键：等真正的那个键
            if (MODIFIER_CODES.has(event.code)) {
              event.preventDefault()
              event.stopPropagation()
              return
            }
            event.preventDefault()
            event.stopPropagation()
            const candidate = normalizeBinding({
              code: event.code,
              alt: event.altKey === true,
              ctrl: event.ctrlKey === true,
              meta: event.metaKey === true,
              shift: event.shiftKey === true,
            })
            if (candidate === undefined) {
              setError(t('needModifier'))
              return
            }
            if (writeBinding(candidate) !== true) {
              setError(t('needModifier'))
              return
            }
            setCurrent({ ...binding })
            setRecording(false)
            setError('')
          }
          window.addEventListener('keydown', onCapture, true)
          return () => {
            capturing = false
            window.removeEventListener('keydown', onCapture, true)
          }
        }, [recording])

        const onReset = () => {
          resetBinding()
          setCurrent({ ...binding })
          setRecording(false)
          setError('')
        }

        const status = error.length > 0
          ? React.createElement('p', { style: ERROR_STYLE, role: 'alert' }, error)
          : recording === true
            ? React.createElement('p', { style: HINT_STYLE }, t('captureHint'))
            : isDefaultBinding(current) === true
              ? React.createElement('p', { style: HINT_STYLE }, t('defaultLabel'))
              : null

        return React.createElement(
          'div',
          { style: CARD_STYLE },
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
                type: 'button',
                onClick: () => {
                  setError('')
                  setRecording((value) => value !== true)
                },
                style: BUTTON_STYLE,
              },
              recording === true ? t('press') : t('change'),
            ),
            isDefaultBinding(current) === true
              ? null
              : React.createElement('button', { type: 'button', onClick: onReset, style: BUTTON_STYLE }, t('reset')),
          ),
          status,
        )
      }

      // 插件设置卡片：设置 → 插件里的"插件配置"页（dshmarket 用的是同一个槽位）。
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
      // 设置 → 插件 的插件卡片列表里也放一份（两个入口指向同一张卡片，dshmarket 同样如此）。
      try {
        if (typeof ctx.inject === 'function') {
          ctx.inject(['settingsScope'], (scoped) => {
            scoped.slots.inject('settings.plugin.item', () =>
              scoped.slots.register(
                { name: 'settings.plugin.item', key: 'dsh-voice-shortcut', locale: NS, inject: () => ({}) },
                () => React.createElement(ShortcutCard),
              ),
            )
          })
        }
      } catch (failure) {
        if (debug === true) console.warn('[voice-shortcut] settings.plugin.item slot unavailable', String(failure))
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
        // 设置面板正在录键：这一下按键归它，插件不许抢
        if (capturing === true) return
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

      window.addEventListener('keydown', onKeydown, true)
      return () => {
        window.removeEventListener('keydown', onKeydown, true)
      }
    }

    // 只依赖 slots：locale 用 ctx.get('locale') 取，取不到就退回内置中文。
    return { inject: ['slots'], apply }
  },
})
