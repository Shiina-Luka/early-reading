# 仁爱版初中英语早读跟读词汇（EarlyReading）

把单文件网页版《九上英语早读跟读词汇》复写成的**纯离线**早读 / 跟读工具，含 Windows 桌面版（Electron + TypeScript）与 Android 版（Capacitor）。在原有九年级上册 Unit 1–6（共 263 个词条）基础上，新增仁爱版八年级、九年级词表与配套音频。

当前版本：**0.2.0-beta.1**（测试版，安装包见 Releases）

## 更新内容

- 新增仁爱版八年级、九年级早读跟读词包及离线音频
- 单词列表移入左侧边栏

## 功能

- 单词列表移入左侧边栏，方便快速浏览与切换词条
- 整段朗读、逐词连读 ×2、点词从该词播放
- 跟读模式：启动 / 停止、自动翻到当前词、换词间隔 0 / 2 / 3 / 4 秒
- 快捷键 ← →、空格、G、R、F；深浅主题、字号、全屏
- 偏好设置持久化；词表与音频全部随安装包 / APK 分发，运行时不联网

> 说明：原网页里的自动翻页、连续滚动、5 档速度、进度条是从未接通的休眠代码，本应用按原版保持一致——保留控件外观与设置记忆，但不启用；「跟读」也不含录音或评分，与原版相同。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `apps/desktop` | Electron 主进程、预加载与渲染层 |
| `apps/android` | Capacitor Android 壳与原生桥接 |
| `packages/core` | 平台无关核心逻辑（常量、布局、循环、偏好、类型） |
| `packages/audio` | 音频端口 `AudioPort` 与 `HTMLAudioElement` 适配器 |
| `resources/packs` | 各册词包：`pack.json`、`vocab.json`、`audio/*.mp3`（含九上及仁爱版八、九年级） |
| `scripts` | 构建与验证脚本（静态审计、安装版 / Android 黑盒验证） |
| `tests` | 单元测试与 Electron E2E |
| `artifacts` | 各阶段报告与验证证据（大文件不入库） |

## 开发与验证

需要 Node.js 22+。

```bash
npm install
npm test          # 类型检查 + 构建 + 单元测试 + Electron E2E + 静态审计
npm run dist:win  # 生成 Windows NSIS 安装器到 release/
```

Android（需要 JDK 21 与 Android SDK）：

```bash
npm run android:apk:debug   # 产物在 apps/android/android/app/build/outputs/apk/debug/app-debug.apk
```

## 数据与音频约定

- 九上原词包 `vocab.json` 保持原值：9 条 `end2 <= end` 由播放逻辑回退到 `end`；`natural` 严格按 `natural === 2 ? 1 : 2` 处理；8 条尾部提示保留 `stopAt + 0.1` 宽限。
- 原九上逻辑 Unit 2 使用原始 `Unit_3.mp3`、Unit 3 使用原始 `Unit_2.mp3`，入库时统一规范命名为 `unit1..6.mp3`，哈希记录在 `pack.json`。
- 新增仁爱版八年级、九年级词包按各自 `pack.json` 与音频命名规范组织，随安装包 / APK 离线分发。
- 原始对照材料 `九上英语早读跟读词汇.html` 与 `aideo/` 保留在仓库中，仅用于静态审计逐字节比对，应用运行时不读取。

## 许可

本项目采用 [MIT License](LICENSE) 开源协议。可以自由使用、修改、分发，包括商业用途，但需保留原作者的版权声明和许可声明。