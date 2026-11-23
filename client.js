/**
 * @local/voice-shortcut — 给应用自带的语音输入按钮加键盘快捷键。
 *
 * 不自己录音、不自己识别：麦克风和"停止/取消"按钮都是 voice-input 插件渲染的，
 * 本插件只负责把按键变成"点那个按钮"。
 *
 *   Alt+V  空闲时：点麦克风按钮开始录音
 *          录音中：点"停止并识别"(■)，把文字插到光标处
 *          识别中：什么都不点（别把这次的识别结果扔掉）
 *          feedback(未识别到语音/识别失败)：点那个"重新录音"麦克风，直接再来一遍
 *   Esc    完全交给 voice-input 自己处理：录音中它取消，刚说完话的
 *          feedback(未识别到语音) 阶段没有可取消的东西，Esc 无效果。
 *          本插件不拦 Esc，Esc-Esc 停止生成也不受影响。
 *
 * 为什么不能用 aria-label 里带"取消"的按钮来"停止"：
 *   voice-input 的 cancel() 是 abort + 回到 idle，**不会**发识别请求。
 *   录音中那个 × 圆钮的 label 就是"取消"，点了等于丢弃这段录音。
 *   真正"停止并识别"的是 [data-voice-activity="recording"] 里 label 为
 *   "停止并识别"(stop) 的圆钮。所以这里按 label 精确挑，绝不猜按钮顺序。
 *
 * 状态栏里有一个 `Alt+V 语音输入` 的小标：它是本插件的自检——看得见就说明插件
 * 已加载、按键监听已挂上；看不见就是没加载（那按什么都不会有反应）。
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
      zh: { badge: 'Alt+V 语音输入', badgeTitle: '按 Alt+V 开始录音，再按一次停止并识别' },
      en: { badge: 'Alt+V voice', badgeTitle: 'Press Alt+V to record, press again to stop and transcribe' },
    }

    const has = (list, value) => list.includes(value)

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
     * 决定这一下 Alt+V 该点谁；action 只用于调试输出。
     *
     * 只要语音行开着，Alt+V 永远优先"接着用"：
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

    function apply(ctx) {
      globalThis.__VOICE_SHORTCUT__ = { loaded: true, phase: 'apply' }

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

      // 自检小标：看得见 = 插件已加载。顺带占住状态栏那个空槽位（原来"读 Zotero 论文"的位置）。
      try {
        ctx.slots.inject('shell.bottom', () =>
          ctx.slots.register(
            { name: 'shell.bottom', locale: NS, inject: () => ({}) },
            () =>
              React.createElement(
                'span',
                {
                  title: t('badgeTitle'),
                  style: {
                    alignItems: 'center',
                    display: 'inline-flex',
                    font: 'inherit',
                    gap: 4,
                    opacity: 0.75,
                    padding: '0 4px',
                    whiteSpace: 'nowrap',
                  },
                },
                t('badge'),
              ),
          ),
        )
      } catch (failure) {
        if (debug === true) console.warn('[voice-shortcut] badge slot unavailable', String(failure))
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

        if (event.altKey !== true || event.ctrlKey === true || event.metaKey === true || event.shiftKey === true) return
        if (event.code !== 'KeyV') return

        const target = findTarget()
        if (target === undefined) {
          if (debug === true) console.warn('[voice-shortcut] Alt+V: no voice button to press')
          return
        }
        // 识别中：吞掉按键但什么都不点，避免手快把识别取消
        event.preventDefault()
        event.stopPropagation()
        if (target.button === undefined) {
          if (debug === true) console.log('[voice-shortcut] Alt+V: waiting', target.action)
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
