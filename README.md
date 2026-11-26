# dsh-voice-shortcut

[English](README.md) | [简体中文](README.zh-CN.md) · 中文全文也在本页末尾（[跳到中文](#简体中文)）

Keyboard shortcuts for the **built-in voice input button** in the DSH (DeepSeek Harness) desktop app.

Press `Alt+V` to start recording, press it again to stop and transcribe. The transcript is inserted at the cursor. The plugin does not record and does not transcribe; the only UI it adds is a shortcut card on the plugin's detail page (no status-bar badge).

The shortcut is **side-aware**: every modifier that exists as two physical keys (`Ctrl`, `Alt`, `Shift`, `Win`) is recorded and matched per side. By default the binding listens to the **left** `Alt` only, so the right `Alt` (often `AltGr`, an IME key, or taken by another app) never triggers a recording. Sides are tracked by listening to `ControlLeft`/`ControlRight`, `AltLeft`/`AltRight`, `ShiftLeft`/`ShiftRight`, `MetaLeft`/`MetaRight`, because `KeyboardEvent.location` describes the pressed key itself, not the modifier. The card's **distinguish left/right modifiers** switch turns this off for users who want either side.

> This plugin only translates a key press into a click on the built-in microphone button. Recording and transcription are done entirely by DSH's bundled `voice-input` plugin, so the behaviour is exactly what you get by clicking with a mouse.

## Shortcuts

| Key | Idle | Recording | Transcribing | Unrecognized / failed |
| --- | --- | --- | --- | --- |
| `LAlt+V` (configurable) | Click the microphone, start recording | Click **Stop and transcribe**, insert text at cursor | Do nothing (avoids cancelling an in-flight result) | Click **Record again** in the row, start the next take |
| `Esc` | Not intercepted, passed to the app | Click **×**, cancel recording | Click **×**, cancel transcription | Click **×**, dismiss the row |

`Esc` is only claimed while the voice row is actually open, so the existing `Esc Esc` stop-generation shortcut keeps working.

The listener is attached on `window` in the **capture phase**, so it also works while the composer has focus. It fires only when `code` matches the binding, all four modifiers match exactly, the recorded side of every modifier is the one actually held (a left-side binding ignores the right key alone and both sides held), it is not inside an IME composition, and it is not an auto-repeat.

## Configuring the shortcut

Plugin manager page → `dsh-voice-shortcut` detail → the **Voice input shortcut** card. Click **Change shortcut** and press the new combination; it applies immediately, no restart.

- At least one of `Ctrl`, `Alt`, or `Win` (⌘ on macOS) is required, otherwise plain typing would trigger it.
- Left and right count as different keys, for **all** modifiers: `Ctrl`, `Alt`, `Shift` and `Win`/`⌘`. A binding recorded with the left key ignores the right one, and vice versa. Printed as `LCtrl`, `RAlt`, `LShift`, `RWin` (no prefix when that modifier was pressed in a way the app could not attribute to a side). Press the exact side you want while recording.
- The card has a **Tell left and right modifiers apart** switch (on by default). Turn it off to make every modifier match either side — the recorded sides are kept, so turning it back on restores the strict behaviour.
- `AltGr` combinations and common editor shortcuts (`Ctrl+V`, `Ctrl+C`, `Ctrl+Z`, …) are refused — otherwise pasting would start a recording.
- The binding lives in browser `localStorage` under `dsh-voice-shortcut:binding` and only affects this machine. If storage is unavailable the binding still applies for the session and the card says so.
- **Reset to default** clears storage and returns to `LAlt+V` (left `Alt` only).

## Why buttons are selected by `aria-label`

Once the voice row is expanded there are **two** round buttons with completely different jobs:

| Label | When it exists | On click |
| --- | --- | --- |
| `Cancel` (×) | Always, inside `[data-voice-activity]` | `cancel()`: aborts the recording, **sends no transcription request**, returns to idle |
| `Stop and transcribe` (■) | Only while `phase === "recording"` | `finish()`: stop → transcribe → insert the text into the draft |

So "the second `Alt+V` just ended everything without transcribing" means the × was clicked. This plugin therefore:

1. reads the phase from `[data-voice-activity]`;
2. while `recording`, looks **only** for a button labelled `Stop and transcribe` / `停止并识别`; when the label is unknown (another UI language) it uses the row's last button (× is always first), and clicks nothing if the row has a single button — it never degrades to clicking ×;
3. while `transcribing` / `requesting`, swallows the key but clicks nothing;
4. in any other open phase (`feedback`), tries **Record again**, then **Start recording**, then falls back to an enabled button in the row that is neither the first (cancel) one nor a menu trigger;
5. when the row is closed, clicks `span[class*="triggerAnchor"] > button` (labelled `Start recording`, or `Set up voice input` when the model is not ready — that opens the setup guide rather than silently doing nothing); with an unknown label it uses the first enabled button in the same anchor.

Each press dispatches the full `pointerdown → mousedown → pointerup → mouseup → click` sequence, because the button's `onMouseDown` calls `preventDefault()` and a bare `click` may not reach React's `onClick`.

## Install

Requires DSH **0.2.2-rc.5** or a compatible release, with the bundled `@deepseek-ai/dsh-experimental-voice-input-bundle` enabled (the speech model must be ready before transcription works).

```bash
# 1) Register the package as a profile dependency (either way)
#    a. link a local checkout:
cd ~/.dsh/profiles/desktop
npm install link:/absolute/path/to/dsh-voice-shortcut
#    b. or install the tarball:
npm install /absolute/path/to/dsh-voice-shortcut-1.0.0.tgz
```

```jsonc
// 2) ~/.dsh/profiles/desktop/package.json
{
  "dsh": {
    "profile": {
      "bundles": [
        // ... other bundles
        "dsh-voice-shortcut"
      ]
    }
  }
}
```

```yaml
# 3) ~/.dsh/profiles/desktop/cordis.patch.yml — append at the end
- insert:
    - id: voice-shortcut
      name: dsh-voice-shortcut
```

```bash
# 4) Restart DSH. A first install always needs a restart; afterwards
#    edits to client.js are picked up by HMR after a page refresh.
```

### Three traps (all hit while building this)

1. **Listing the package in `dsh.profile.bundles` alone does not load it.** `dsh-client-modules` only scans `ctx.loader.entries()`, so a local package must also be inserted as a loader row in the profile's `cordis.patch.yml` (step 3).
2. **`exports` must contain `"./package.json": "./package.json"`.** The client-package scanner locates the manifest through `<package>/package.json`; without the export it fails with `ERR_PACKAGE_PATH_NOT_EXPORTED` and the plugin never reaches `window.__DSH_BOOT__`.
3. **Do not set `dsh.client.immediately`.** It skips the `inject` dependency resolution.

## Diagnostics

Open DevTools with `Ctrl+Shift+I`:

- `window.__VOICE_SHORTCUT__` exists (`{ loaded: true, phase: 'apply', binding, label, setBinding, classifyCapture, modState, resetBinding }`) → the plugin registered; `label()` is the binding currently in force, `modState()` reports which side of each modifier is currently held (`{ ctrl: { left, right }, alt: …, shift: …, meta: … }`).
- Debug logging is off by default. To see key-press logs, run `globalThis.__VOICE_SHORTCUT_DEBUG__ = true` in the console and reload. Each press then logs one line such as
  `[voice-shortcut] stop → phase=recording action=stop target=停止并识别 rowButtons=[取消 | 停止并识别]`,
  which tells you the phase, the button that was clicked, and every button present in the row.

> The desktop GUI is behind a token gateway (a cookie-less request returns `dsh web authentication required`), so an external browser cannot open it — the console is only reachable inside the DSH window.

## Development

```
node tests/client-harness.mjs client.js      # or: npm test
```

`tests/client-harness.mjs` builds a fake DOM, a fake `__ModuleLoader__` and a fake React inside `node:vm`. It covers:

loader id and inject, no status-bar badge, the settings card registration and its static render (including the side switch), the capture-phase listener, clicking the microphone when idle, **clicking stop (not cancel) while recording**, doing nothing while transcribing, clicking *Record again* in the `feedback` phase, never clicking cancel when there is no retry button, structural fallbacks when the UI language is unknown (German), `Esc` clicking × in `feedback` and while recording, `Esc` being passed through when no row is open, still clicking the microphone when the model is not ready, ignoring `Alt+Shift+V` / `Ctrl+Alt+V` / IME composition / auto-repeat / other keys, **per-side matching for every modifier (left vs right `Ctrl`/`Alt`/`Shift`, both sides held, `strictSides` off accepting either side, legacy `altSide` bindings still honoured)**, re-resolving the button after a DOM remount, not consuming the key when no button exists, not clicking a disabled microphone, never falling back to cancel when the stop button is missing, custom-binding validation and persistence, the binding staying active when `localStorage` throws, the key-capture classifier (`Esc` / `Tab` / `AltGr` / `Ctrl+V` / bare modifier / bare letter / IME, and recording which side of each modifier was pressed), and removing the listeners on teardown.

## Limitations

- Works only while the DSH desktop window has focus. A truly global hotkey (active while another window has focus) requires a change in the desktop main process and is outside the reach of a web plugin.
- The shortcut card uses the `plugins.bundle.config` slot, so it lives on the **bundle detail page in the plugin manager**. DSH 0.2.2 only renders the apps' own tabs under *Settings → Plugins* (there is no `settings.plugin.item` slot), so the card does not appear there.
- Depends on the built-in `voice-input` DOM anchors and labels (`span[class*="triggerAnchor"]`, `[data-voice-activity]`, `开始录音` / `停止并识别` / `重新录音` / `取消`). If upstream changes the anchors or the language, update the label table at the top of `client.js`; when a label cannot be recognized the structural fallbacks (last button / skip the first) still avoid clicking ×.

## License

MIT

---

## 简体中文

> 本节与 [README.zh-CN.md](README.zh-CN.md) 内容一致，放在同一页是为了让插件详情页里也能直接读到中文。

给 DSH（DeepSeek Harness）桌面端**自带的语音输入按钮**加键盘快捷键。

按 `Alt+V` 开始录音，再按一次停止并识别；识别结果直接插入光标处。本插件不自己录音、不自己识别，界面上只有插件详情页里的一张快捷键卡片（状态栏不加任何标记）。

快捷键**区分左右**：凡是有左右两个物理键的修饰键（`Ctrl`、`Alt`、`Shift`、`Win`）都按侧记录、按侧匹配。默认只认**左** `Alt`，右 `Alt`（常被当作 `AltGr`、输入法切换键或被别的程序占用）不会触发录音。左右由监听 `ControlLeft`/`ControlRight`、`AltLeft`/`AltRight`、`ShiftLeft`/`ShiftRight`、`MetaLeft`/`MetaRight` 单独跟踪 —— `KeyboardEvent.location` 描述的是"被按下的那个键本身"，按 `V` 时它永远是 0，靠它区分不了左右。卡片上的「区分左右修饰键」开关可以关掉这个行为，让任一侧都能触发。

> 本插件只是"按键盘 → 点内置那个麦克风按钮"。麦克风、录音、识别全部由 DSH 内置的 voice-input 插件完成，所以行为和你用鼠标点完全一致。

### 快捷键

| 按键 | 空闲 | 录音中 | 识别中 | 未识别到语音 / 识别失败 |
| --- | --- | --- | --- | --- |
| `LAlt+V`（可改） | 点麦克风，开始录音 | 点「停止并识别」，文字插入光标处 | 不点（防止误取消） | 点行里的「重新录音」，直接开始下一轮 |
| `Esc` | 不拦截，交回应用 | 点 × 取消录音 | 点 × 取消识别 | 点 × 关掉这一行 |

`Esc` 只在语音行真的开着时才会被拦下，所以 `Esc Esc` 停止生成的原有能力不受影响。

按键监听挂在 `window` 的**捕获阶段**，输入框有焦点时同样生效。触发条件是「`code` 与绑定一致」「`alt` / `ctrl` / `meta` / `shift` 四个修饰键与绑定完全一致」「区分左右时，绑了哪一侧就确实要那一侧按着（另一侧单独按着不算，两侧同时按着也不算）」「不在输入法组合中」「不是长按重复」。

### 自定义快捷键

插件管理页 → `dsh-voice-shortcut` 详情 → 配置区里的「语音输入快捷键」卡片：点「修改快捷键」，直接按新组合键即可，改完立刻生效，不用重启。

- 至少包含 `Ctrl`、`Alt` 或 `Win`（macOS 是 `⌘`）之一，否则在输入框里打字就会误触发。
- 左和右算不同的键，而且对**所有**修饰键都成立：`Ctrl`、`Alt`、`Shift`、`Win`/`⌘`。用左 `Ctrl` 录下的绑定不认右 `Ctrl`，反之亦然；卡片上显示成 `LCtrl`、`RAlt`、`LShift`、`RWin`（那一侧判断不出来时就不带前缀）。录的时候按你想要的那一侧。
- 卡片上的「区分左右修饰键」开关默认打开；关掉后这份绑定不再看左右（记录下来的侧别还在，重新打开就恢复严格匹配）。
- 拒绝 `AltGr` 组合（Windows 上是 `Ctrl+Alt`，会和打特殊字符冲突）和编辑器常用键（`Ctrl+V`/`Ctrl+C`/`Ctrl+Z` 等，否则粘贴会变成录音）。
- 绑定存在浏览器 `localStorage` 的 `dsh-voice-shortcut:binding`，只影响本机；存不下时本次会话仍生效，卡片会提示刷新后会恢复默认。
- 卡片上的「恢复默认」清掉存储，回到 `LAlt+V`（只用左 `Alt`）。

### 为什么按 `aria-label` 找按钮

voice-input 展开后那一行里有**两个**圆钮，职责完全不同：

| label | 出现时机 | 点击后 |
| --- | --- | --- |
| `取消`（×） | `[data-voice-activity]` 里始终存在 | `cancel()`：中止录音，**不发识别请求**，直接回 idle |
| `停止并识别`（■） | 仅 `phase === "recording"` 时出现 | `finish()`：停止 → 发识别 → 把文字插进草稿 |

所以"再按一次 Alt+V 直接结束了、不能识别"就是点到了那个 ×。本插件按这个规则挑按钮：

1. 先读 `[data-voice-activity]` 的阶段；
2. `recording` 时只找 label 为 `停止并识别` / `Stop and transcribe` 的按钮；label 不认识（别的语言）时取行里最后一个按钮（× 永远在最前），行里只有一个按钮就什么都不点，绝不退化成点 ×；
3. `transcribing` / `requesting` 时吞掉按键但不点任何东西；
4. 其它已打开的阶段（`feedback`）先找「重新录音」，再找「开始录音」，最后兜底取行里除第一个（取消）之外、不带 `aria-haspopup` 的按钮；
5. 行没开时点 `span[class*="triggerAnchor"] > button`（label 是 `开始录音`；模型没就绪时是 `打开语音输入引导`，点了会打开安装引导，快捷键不会失效）；label 不认识时退回到同一个位置上的第一个可点按钮。

点击时补齐 `pointerdown → mousedown → pointerup → mouseup → click` 全套事件：按钮的 `onMouseDown` 里带了 `preventDefault()`，只派发 `click` 不一定触得到 React 的 `onClick`。

### 安装

需要 DSH **0.2.2-rc.5** 或兼容版本，且已启用内置的 `@deepseek-ai/dsh-experimental-voice-input-bundle`（语音模型就绪后才能识别）。

```bash
# 1) 把包放进 profile 依赖（任选其一）
#    a. 本地目录：
cd ~/.dsh/profiles/desktop
npm install link:/绝对路径/dsh-voice-shortcut
#    b. 或者装 tarball：
npm install /绝对路径/dsh-voice-shortcut-1.0.0.tgz
```

```jsonc
// 2) ~/.dsh/profiles/desktop/package.json
{
  "dsh": {
    "profile": {
      "bundles": [
        // ... 其它 bundle
        "dsh-voice-shortcut"
      ]
    }
  }
}
```

```yaml
# 3) ~/.dsh/profiles/desktop/cordis.patch.yml —— 末尾追加
- insert:
    - id: voice-shortcut
      name: dsh-voice-shortcut
```

```bash
# 4) 重启 DSH。首次安装必须重启；之后只改 client.js 走 HMR，刷新页面即可。
```

#### 三个坑（都踩过）

1. **只写进 `dsh.profile.bundles` 不会加载。** `dsh-client-modules` 只扫 `ctx.loader.entries()`，本地包必须在 profile 的 `cordis.patch.yml` 里插成 loader 行（步骤 3）。
2. **`exports` 里必须有 `"./package.json": "./package.json"`。** 客户端包扫描用 `<包名>/package.json` 定位清单，缺了会报 `ERR_PACKAGE_PATH_NOT_EXPORTED`，插件永远进不了 `window.__DSH_BOOT__`。
3. **`dsh.client.immediately` 不要写。** 它会跳过 `inject` 的依赖解析。

### 自检

`Ctrl+Shift+I` 打开控制台：

- `window.__VOICE_SHORTCUT__` 存在（`{ loaded: true, phase: 'apply', binding, label, setBinding, classifyCapture, modState, resetBinding }`）→ 插件已注册；`label()` 是当前生效的组合键，`modState()` 返回此刻每个修饰键按着哪一侧（`{ ctrl: { left, right }, alt: …, shift: …, meta: … }`）。
- 调试日志默认关闭；要看按键日志，先在控制台执行 `globalThis.__VOICE_SHORTCUT_DEBUG__ = true` 再刷新页面。开启后每次按键会打印一行，形如
  `[voice-shortcut] stop → phase=recording action=stop target=停止并识别 rowButtons=[取消 | 停止并识别]`，
  直接告诉你此刻的阶段、点的是哪个按钮、行里有哪些按钮。

> 桌面端 GUI 有 token 网关（无 cookie 返回 `dsh web authentication required`），外部浏览器打不开，控制台只在 DSH 窗口里能看。

### 开发

```
node tests/client-harness.mjs client.js      # 或 npm test
```

`tests/client-harness.mjs` 用 `node:vm` 搭了假 DOM / 假 `__ModuleLoader__` / 假 React，覆盖：

loader id 与 inject、不注册状态栏小标、设置卡片注册与静态渲染（含「区分左右」开关）、捕获阶段监听、空闲点麦克风、**录音中只点停止不点取消**、识别中不点、`feedback` 点重新录音、`feedback` 无重录时也不点取消、label 不认识时（德语界面）三种阶段的结构兜底、`Esc` 在 `feedback` / 录音中分别点 ×、行没开时 `Esc` 放行、模型未就绪仍能点、`Alt+Shift+V` / `Ctrl+Alt+V` / 组合输入 / 长按重复 / 其它键不触发、**所有修饰键的左右分侧匹配（左/右 Ctrl、Alt、Shift 分开，两侧同时按不触发，关掉 `strictSides` 后任一侧都算，旧版 `altSide` 绑定继续生效）**、DOM 重挂后重新找到按钮、没有按钮不抛错也不吃键、`disabled` 不点、**没有停止按钮时不退化成点取消**、自定义绑定的校验与持久化、`localStorage` 存不下时仍生效、录键判定（Esc / Tab / AltGr / `Ctrl+V` / 单修饰键 / 纯字母 / 输入法组合，以及录下每个修饰键按的是哪一侧）、卸载后移除监听。

### 已知限制

- 只在 DSH 桌面端窗口有焦点时生效。系统级全局热键（窗口失焦也能触发）需要改桌面端主进程，不在 web 插件能力范围内。
- 快捷键卡片用 `plugins.bundle.config` 槽位，挂在**插件管理页的 bundle 详情**里。DSH 0.2.2 的「设置 → 插件」只渲染应用自己的 tab（没有 `settings.plugin.item` 这个槽），所以卡片不会出现在那个页面。
- 依赖 voice-input 的 DOM 锚点与文案（`span[class*="triggerAnchor"]`、`[data-voice-activity]`、`开始录音` / `停止并识别` / `重新录音` / `取消`）。官方改锚点或改语言时需要同步 `client.js` 顶部的 label 表；认不出文案时按结构兜底（取最后一个 / 跳过第一个按钮），仍然避开 ×。

### License

MIT
