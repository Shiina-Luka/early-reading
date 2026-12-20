# 九上英语早读跟读词汇（EarlyReading）

把单文件网页版《九上英语早读跟读词汇》复写成的**纯离线**早读 / 跟读工具，含 Windows 桌面版（Electron + TypeScript）与 Android 版（Capacitor）。覆盖九年级上册 Unit 1–6，共 263 个词条。

当前版本：**0.1.0-beta.1**（首个测试版，安装包见 Releases）

## 功能

与原网页版「实际可达行为」逐条对齐（84 项验收清单见 [`artifacts/stage2/阶段2功能清单.md`](artifacts/stage2/阶段2功能清单.md)）：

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
| `resources/packs/grade9-vol1` | `pack.json`、`vocab.json`、`audio/unit1..6.mp3` |
| `scripts` | 构建与验证脚本（静态审计、安装版 / Android 黑盒验证） |
| `tests` | 单元测试与 Electron E2E |
| `artifacts` | 各阶段报告与验证证据（大文件不入库） |

## 开发与验证

需要 Node.js 22+。

```bash
npm install
npm test          # 类型检查 + 构建 + 26 项单元测试 + 8 项 Electron E2E + 16 项静态审计
npm run dist:win  # 生成 Windows NSIS 安装器到 release/
```

Android（需要 JDK 21 与 Android SDK）：

```bash
npm run android:apk:debug   # 产物在 apps/android/android/app/build/outputs/apk/debug/app-debug.apk
```

## 数据与音频约定

- `vocab.json` 保持原值：9 条 `end2 <= end` 由播放逻辑回退到 `end`；`natural` 严格按 `natural === 2 ? 1 : 2` 处理；8 条尾部提示保留 `stopAt + 0.1` 宽限。
- 逻辑 Unit 2 使用原始 `Unit_3.mp3`、Unit 3 使用原始 `Unit_2.mp3`（阶段 1 音频对齐确认），入库时统一规范命名为 `unit1..6.mp3`，哈希记录在 `pack.json`。
- 原始对照材料 `九上英语早读跟读词汇.html` 与 `aideo/` 保留在仓库中，仅用于静态审计逐字节比对，应用运行时不读取。

## 许可

暂未指定开源许可证，保留所有权利。
