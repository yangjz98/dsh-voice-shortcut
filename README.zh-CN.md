# dsh-voice-shortcut

[English](https://github.com/yangjz98/dsh-voice-shortcut/blob/main/README.md) | [简体中文](https://github.com/yangjz98/dsh-voice-shortcut/blob/main/README.zh-CN.md)

给 DSH（DeepSeek Harness）桌面端**自带的语音输入按钮**加键盘快捷键。

按 `Alt+V` 开始录音，再按一次停止并识别；识别结果直接插入光标处。本插件不自己录音、不自己识别，界面上只有插件详情页里的一张快捷键卡片（状态栏不加任何标记）。

快捷键**区分左右**：凡是有左右两个物理键的修饰键（`Ctrl`、`Alt`、`Shift`、`Win`）都按侧记录、按侧匹配。默认只认**左** `Alt`，右 `Alt`（常被当作 `AltGr`、输入法切换键或被别的程序占用）不会触发录音。左右由监听 `ControlLeft`/`ControlRight`、`AltLeft`/`AltRight`、`ShiftLeft`/`ShiftRight`、`MetaLeft`/`MetaRight` 单独跟踪 —— `KeyboardEvent.location` 描述的是"被按下的那个键本身"，按 `V` 时它永远是 0，靠它区分不了左右。卡片上的「区分左右修饰键」开关可以关掉这个行为，让任一侧都能触发。

> 本插件只是"按键盘 → 点内置那个麦克风按钮"。麦克风、录音、识别全部由 DSH 内置的 voice-input 插件完成，所以行为和你用鼠标点完全一致。

## 快捷键

| 按键 | 空闲 | 录音中 | 识别中 | 未识别到语音 / 识别失败 |
| --- | --- | --- | --- | --- |
| `LAlt+V`（可改） | 点麦克风，开始录音 | 点「停止并识别」，文字插入光标处 | 不点（防止误取消） | 点行里的「重新录音」，直接开始下一轮 |
| `Esc` | 不拦截，交回应用 | 点 × 取消录音 | 点 × 取消识别 | 点 × 关掉这一行 |

`Esc` 只在语音行真的开着时才会被拦下，所以 `Esc Esc` 停止生成的原有能力不受影响。

按键监听挂在 `window` 的**捕获阶段**，输入框有焦点时同样生效。触发条件是「`code` 与绑定一致」「`alt` / `ctrl` / `meta` / `shift` 四个修饰键与绑定完全一致」「区分左右时，绑了哪一侧就确实要那一侧按着（另一侧单独按着不算，两侧同时按着也不算）」「不在输入法组合中」「不是长按重复」。

## 自定义快捷键

插件管理页 → `dsh-voice-shortcut` 详情 → 配置区里的「语音输入快捷键」卡片：点「修改快捷键」，直接按新组合键即可，改完立刻生效，不用重启。

- 至少包含 `Ctrl`、`Alt` 或 `Win`（macOS 是 `⌘`）之一，否则在输入框里打字就会误触发。
- 左和右算不同的键，而且对**所有**修饰键都成立：`Ctrl`、`Alt`、`Shift`、`Win`/`⌘`。用左 `Ctrl` 录下的绑定不认右 `Ctrl`，反之亦然；卡片上显示成 `LCtrl`、`RAlt`、`LShift`、`RWin`（那一侧判断不出来时就不带前缀）。录的时候按你想要的那一侧。
- 卡片上的「区分左右修饰键」开关默认打开；关掉后这份绑定不再看左右（记录下来的侧别还在，重新打开就恢复严格匹配）。
- 拒绝 `AltGr` 组合（Windows 上是 `Ctrl+Alt`，会和打特殊字符冲突）和编辑器常用键（`Ctrl+V`/`Ctrl+C`/`Ctrl+Z` 等，否则粘贴会变成录音）。
- 绑定存在浏览器 `localStorage` 的 `dsh-voice-shortcut:binding`，只影响本机；存不下时本次会话仍生效，卡片会提示刷新后会恢复默认。
- 卡片上的「恢复默认」清掉存储，回到 `LAlt+V`（只用左 `Alt`）。

## 为什么按 `aria-label` 找按钮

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

## 安装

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

### 三个坑（都踩过）

1. **只写进 `dsh.profile.bundles` 不会加载。** `dsh-client-modules` 只扫 `ctx.loader.entries()`，本地包必须在 profile 的 `cordis.patch.yml` 里插成 loader 行（步骤 3）。
2. **`exports` 里必须有 `"./package.json": "./package.json"`。** 客户端包扫描用 `<包名>/package.json` 定位清单，缺了会报 `ERR_PACKAGE_PATH_NOT_EXPORTED`，插件永远进不了 `window.__DSH_BOOT__`。
3. **`dsh.client.immediately` 不要写。** 它会跳过 `inject` 的依赖解析。

## 自检

`Ctrl+Shift+I` 打开控制台：

- `window.__VOICE_SHORTCUT__` 存在（`{ loaded: true, phase: 'apply', binding, label, setBinding, classifyCapture, modState, resetBinding }`）→ 插件已注册；`label()` 是当前生效的组合键，`modState()` 返回此刻每个修饰键按着哪一侧（`{ ctrl: { left, right }, alt: …, shift: …, meta: … }`）。
- 调试日志默认关闭；要看按键日志，先在控制台执行 `globalThis.__VOICE_SHORTCUT_DEBUG__ = true` 再刷新页面。开启后每次按键会打印一行，形如
  `[voice-shortcut] stop → phase=recording action=stop target=停止并识别 rowButtons=[取消 | 停止并识别]`，
  直接告诉你此刻的阶段、点的是哪个按钮、行里有哪些按钮。

> 桌面端 GUI 有 token 网关（无 cookie 返回 `dsh web authentication required`），外部浏览器打不开，控制台只在 DSH 窗口里能看。

## 开发

```
node tests/client-harness.mjs client.js      # 或 npm test
```

`tests/client-harness.mjs` 用 `node:vm` 搭了假 DOM / 假 `__ModuleLoader__` / 假 React，覆盖：

loader id 与 inject、不注册状态栏小标、设置卡片注册与静态渲染（含「区分左右」开关）、捕获阶段监听、空闲点麦克风、**录音中只点停止不点取消**、识别中不点、`feedback` 点重新录音、`feedback` 无重录时也不点取消、label 不认识时（德语界面）三种阶段的结构兜底、`Esc` 在 `feedback` / 录音中分别点 ×、行没开时 `Esc` 放行、模型未就绪仍能点、`Alt+Shift+V` / `Ctrl+Alt+V` / 组合输入 / 长按重复 / 其它键不触发、**所有修饰键的左右分侧匹配（左/右 Ctrl、Alt、Shift 分开，两侧同时按不触发，关掉 `strictSides` 后任一侧都算，旧版 `altSide` 绑定继续生效）**、DOM 重挂后重新找到按钮、没有按钮不抛错也不吃键、`disabled` 不点、**没有停止按钮时不退化成点取消**、自定义绑定的校验与持久化、`localStorage` 存不下时仍生效、录键判定（Esc / Tab / AltGr / `Ctrl+V` / 单修饰键 / 纯字母 / 输入法组合，以及录下每个修饰键按的是哪一侧）、卸载后移除监听。

## 已知限制

- 只在 DSH 桌面端窗口有焦点时生效。系统级全局热键（窗口失焦也能触发）需要改桌面端主进程，不在 web 插件能力范围内。
- 快捷键卡片用 `plugins.bundle.config` 槽位，挂在**插件管理页的 bundle 详情**里。DSH 0.2.2 的「设置 → 插件」只渲染应用自己的 tab（没有 `settings.plugin.item` 这个槽），所以卡片不会出现在那个页面。
- 依赖 voice-input 的 DOM 锚点与文案（`span[class*="triggerAnchor"]`、`[data-voice-activity]`、`开始录音` / `停止并识别` / `重新录音` / `取消`）。官方改锚点或改语言时需要同步 `client.js` 顶部的 label 表；认不出文案时按结构兜底（取最后一个 / 跳过第一个按钮），仍然避开 ×。

## License

MIT
