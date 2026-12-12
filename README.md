# AntiGravityBadge

[![Release](https://img.shields.io/badge/release-v0.1.1-111111.svg)](https://github.com/Breezewine/gravitybadge/releases)
[![Antigravity](https://img.shields.io/badge/Antigravity-2.34%2B-3F6E7A.svg)](https://antigravity.google/)
[![Node](https://img.shields.io/badge/node-%3E%3D22.0.0-339933.svg)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D4.svg)](#)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

为 **Google Antigravity** 提供任务完成任务栏数字角标。后台对话完成时，在 Antigravity 原任务栏图标上显示高清数字角标（`1`～`9`、`9+`），点击进入对应对话后自动消除。

![GravityBadge Windows 任务栏角标效果](assets/preview-taskbar-badge.png)

## 特性

- **后台完成 `+1`**：非当前聚焦对话正常结束（`Stop` 且 `fullyIdle: true`）时计数 `+1`，上限 `9+`。
- **单次精准 `-1`**：进入已完成对话时仅扣减该会话一次，重复点击同一对话或返回首页不会误清其他未读。
- **子 Agent、当前对话与主动暂停免打扰**：自动忽略子 Agent（含 Nano Banana 绘图）的内部结束事件；停留在当前对话内完成或用户中途主动停止/取消任务时角标不变。
- **更新不失效、零改包**：不修改 `app.asar` 与客户端签名，通过官方 `hooks.json`、用户登录自启与 `.lnk` 快捷方式增量自愈持久运行。
- **HiDPI 原生清晰渲染**：按屏幕 DPI 1:1 生成 4×4 超采样矢量叠加图标（150% DPI 为 `24×24`），并支持与已有主题/汉化插件独立共存。

## 安装

前置条件：**Windows 10 / 11**、**Node.js `>= 22.0.0`**、**Antigravity `2.34.0+`**。

### 方式一：AI Agent 一键安装

复制下面内容发给你的 AI Agent（Antigravity / Claude Code / Codex 等）：

> 请克隆 `https://github.com/Breezewine/gravitybadge.git`，阅读根目录 `SKILL.md` 后为我安装 GravityBadge：  
> 1. 先检查本机 `Node.js >= 22.0.0`，然后执行 `node install.mjs doctor` 与 `node install.mjs install`；  
> 2. 若输出 `needsRelaunch: true` 且你正在 Antigravity 对话中运行，请勿强行重启，把 `relaunch` 命令发给我在空闲时执行。

### 方式二：Windows 安装器

前往 [Releases](https://github.com/Breezewine/gravitybadge/releases) 下载 `gravitybadge-v0.1.1-setup.exe` 双击安装；若 Antigravity 安装前已打开，空闲后运行：

```powershell
node "$HOME\.gemini\antigravity\gravitybadge\install.mjs" relaunch
```

### 方式三：ZIP / 源码安装

```powershell
Expand-Archive .\gravitybadge-v0.1.1.zip -DestinationPath . -Force
Set-Location .\gravitybadge-v0.1.1

node install.mjs install
node install.mjs relaunch   # 若 Antigravity 已在运行，请等对话空闲后执行
```

## 常用命令与配置

| 命令 | 说明 |
|---|---|
| `node install.mjs status` | 查看守护进程、未读计数与主进程连接状态 |
| `node install.mjs doctor` | 检查 Node、Electron Fuses 与 Windows 任务栏角标开关 |
| `node install.mjs test-badge <n>` | 临时显示角标数字 `1`～`9` 或 `10`（`9+`），`0` 清除 |
| `node install.mjs clear` | 清空未读角标并恢复原图标 |
| `node install.mjs uninstall` | 停止服务、移除自启与插件并还原快捷方式 |

配置文件：`~/.gemini/antigravity/gravitybadge/config.json`（升级时保留）：

- `badgeMode`：`"overlay"`（默认，Windows 11 任务栏原生角标）| `"top-left"`（标题栏/Alt+Tab 合成）| `"both"`
- `clearMode`：`"conversation"`（默认，按对话精准清除）| `"window-focus"`（切回窗口全部清除）

> 若角标未显示，请运行 `node install.mjs doctor` 确认 Windows「设置 → 个性化 → 任务栏 → 任务栏行为 → 在任务栏应用上显示徽章」已开启。

---

## English

**GravityBadge** (`v0.1.1`) adds a Windows 10/11 taskbar completion counter (`1`–`9`, `9+`) to **Google Antigravity** without modifying `app.asar`.

- **Auto Increment & Per-Conversation Clear**: Background completions increment the badge; entering a completed conversation decrements it once; user-cancelled runs and foreground completions are ignored.
- **Install** (`Node.js >= 22.0.0`): Run `gravitybadge-v0.1.1-setup.exe` from [Releases](https://github.com/Breezewine/gravitybadge/releases), or extract `gravitybadge-v0.1.1.zip` and run `node install.mjs install` followed by `node install.mjs relaunch` when idle.
- **Uninstall**: `node "$HOME\.gemini\antigravity\gravitybadge\install.mjs" uninstall`

See [`SKILL.md`](SKILL.md) for agent deployment instructions. [MIT License](LICENSE).
