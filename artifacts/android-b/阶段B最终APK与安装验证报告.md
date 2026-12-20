# Android 阶段 B：最终 APK 与安装验证报告

日期：2026-12-19（Asia/Shanghai）  
状态：**阶段 B 已完成，最终包在 Android 模拟器上 9/9 通过。**

这是可直接安装的 **debug APK**（不是阶段 A 带有应用内 E2E 测试接口的测试包，也不是 release 发布包）。它使用 Android 调试证书签名，可以旁加载安装；签名信息及限制见第 6 节。

## 1. 最终交付物

| 产物 | 路径 | 大小 | SHA-256 |
|---|---|---:|---|
| 最终安装包 | [EarlyReading-Android-v1.0-debug.apk](<D:/郁/DeepSeek/artifacts/android-b/EarlyReading-Android-v1.0-debug.apk>) | 31,757,165 bytes | `2004a38abec4e6ce02cfd64e38a3169824d92430a5a035b903c294a86314f664` |
| 最终包实测结果 | [device-results.json](<D:/郁/DeepSeek/artifacts/android-b/device-results.json>) | 12,456 bytes | `baa8dec6a6cff0a1eddeb8a76395e26b2e8faadee29a4e9c9e163ebb51890913` |
| 机器可读状态 | [stageB-status.json](<D:/郁/DeepSeek/artifacts/android-b/stageB-status.json>) | — | — |
| 设备安装后回拉的 APK | [device-installed.apk](<D:/郁/DeepSeek/artifacts/android-b/device-installed.apk>) | 31,757,165 bytes | `2004a38abec4e6ce02cfd64e38a3169824d92430a5a035b903c294a86314f664` |
| 最终界面截图 | [stageB-final.png](<D:/郁/DeepSeek/artifacts/android-b/stageB-final.png>) | 246,697 bytes | `f64bcde43a4c58e7d33fff87a246e3f7db723141e22cf57dd45520c09c8193be` |
| 构建日志 | [build-final.log](<D:/郁/DeepSeek/artifacts/android-b/build-final.log>) | 5,907 bytes | `bbfcee637c1e8211fdeb579deb4bfe70747367a0e77bde63e316f4e97105f1d5` |
| 最终包验证日志 | [device-verification.log](<D:/郁/DeepSeek/artifacts/android-b/device-verification.log>) | 77 bytes | — |

安装到设备后的 `/data/app/.../base.apk` 已回拉，SHA-256 与交付 APK **完全相同**。最终 APK 和验证结果文件均已保留。

## 2. 最终 APK 身份

- 包名：`com.classroom.earlyreading`
- 应用名：`英语早读`
- 启动 Activity：`com.classroom.earlyreading.MainActivity`
- 版本：`versionName=1.0`，`versionCode=1`
- 编译/目标 SDK：37；最低 SDK：26
- 构建类型：debug；日志结论：`BUILD SUCCESSFUL`
- 权限：仅 `com.classroom.earlyreading.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`；**没有 `INTERNET`，没有外部存储权限**
- 包内资产：9 上 **6 个单元、263 条词、6 个 MP3**，以及同一套平台无关 `core`、`AudioPort` 实现、HTML/CSS/图标
- **最终包内 `e2eTestHook=false`**；启动后 `window.__earlyReadingTest === undefined`，应用内测试接口确实未启用
- APK 内不依赖 `D:\`、开发目录或外部音频目录

六单元在应用内均是本地资产 URL，例如 `https://localhost/packs/grade9-vol1/audio/unit1.mp3`；这里的 `https://localhost` 是 Capacitor 在 WebView 内处理的本地资源入口，不是互联网地址。B4 观测到六个 URL 分别为 `unit1.mp3` 到 `unit6.mp3`，与清单一一对应。

## 3. 构建方式（本机 Windows 实测）

本机环境：Windows 11 x64、Node 24、JDK 21（`D:\JDK\jdk-21.0.11`）、Android SDK 37、Capacitor 9.2、Gradle 9.8.2。依赖已经安装，可直接重新构建。

```powershell
$env:JAVA_HOME = 'D:\JDK\jdk-21.0.11'
$env:ANDROID_HOME = 'D:\Android\sdk'
$env:ANDROID_SDK_ROOT = 'D:\Android\sdk'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

# 默认不带 --e2e：最终发布用测试接口关闭
npm run android:apk:debug

Copy-Item 'apps\android\android\app\build\outputs\apk\debug\app-debug.apk' `
  'artifacts\android-b\EarlyReading-Android-v1.0-debug.apk' -Force
```

等价的分步命令是 `npm run android:sync` 后执行 `apps/android/android/gradlew.bat assembleDebug`。`android:apk:debug` 会先重建桌面前端 bundle、生成 Android `www`、注入原生 bootstrap 桥接并 `cap sync`，再构建 APK；**不会**带 `--e2e`。本次构建的完整日志在 [build-final.log](<D:/郁/DeepSeek/artifacts/android-b/build-final.log>)。

源码入口：

- 构建脚本：[scripts/build-android.mjs](<D:/郁/DeepSeek/scripts/build-android.mjs>)
- Android 平台桥接：[apps/android/web/android-bridge.ts](<D:/郁/DeepSeek/apps/android/web/android-bridge.ts>)
- 原生 MainActivity：[MainActivity.java](<D:/郁/DeepSeek/apps/android/android/app/src/main/java/com/classroom/earlyreading/MainActivity.java>)
- 固定资源：[resources/packs/grade9-vol1](<D:/郁/DeepSeek/resources/packs/grade9-vol1>)

Android 端只增加壳、资源打包和平台适配器；`packages/core` 与 `packages/audio/src/port.ts` 没有因 Android 重写，也没有新增录音、评分、搜索等功能。

## 4. 安装到设备

### 手机安装

把 `EarlyReading-Android-v1.0-debug.apk` 传到 Android 手机，允许该文件来源安装后点开 APK。系统会因使用调试证书而显示“未知开发者/未知来源”提示，这是 debug 包的预期行为。APK 内已包含全部词汇与音频，安装完成后无需复制 `vocab.json`、无需选择音频路径，也无需联网。

### ADB 安装（本次实测方式）

```powershell
$adb = 'D:\Android\sdk\platform-tools\adb.exe'
& $adb devices
& $adb install -r 'artifacts\android-b\EarlyReading-Android-v1.0-debug.apk'
& $adb shell am start -n com.classroom.earlyreading/.MainActivity
```

若曾安装阶段 A 的测试包，建议先 `adb uninstall com.classroom.earlyreading`，再全新安装最终包。最终 APK 与设备安装后回拉 APK 哈希一致，证明安装的是这一份产物。

### 复验命令

```powershell
$env:ANDROID_HOME = 'D:\Android\sdk'
$env:ANDROID_SDK_ROOT = 'D:\Android\sdk'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
node scripts/verify-android-final.mjs --serial emulator-5554 `
  --apk artifacts/android-b/EarlyReading-Android-v1.0-debug.apk --install `
  --screenshot artifacts/android-b/stageB-final.png `
  --out artifacts/android-b/device-results.json
```

该脚本是**应用外**的 QA 工具，不属于 APK：通过 debug WebView 的调试通道，用 ADB 原生点击与页面交互；断言读取页面 DOM 和真实 `HTMLAudioElement` 状态，不依赖 `window.__earlyReadingTest`。APK 中该对象保持未定义。

## 5. 最终包在 Android 模拟器上的实测：9/9 PASS

设备：AVD `EarlyReading_API30`，Android 11（API 30），x86_64，1080×1920，Android System WebView 83.0.4103.120；WHPX 硬件加速。测试开始时间 `2026-12-19T07:58:05.302Z`，结束 `2026-12-19T07:58:46.895Z`，`runtimeExceptions=[]`，脚本退出码 0，输出 `PASS 9/9 final-APK checks`。

| 编号 | 结果 | 实际测得的证据 |
|---|---|---|
| B1 | PASS | 交付 APK、装机后 `/data/app/.../base.apk`（回拉）和结果记录三者 SHA-256 一致：`2004a38a…f664`；大小 31,757,165 bytes。 |
| B2 | PASS | APK 静态权限检查无 `INTERNET`、无外部存储等禁止权限；设备飞行模式为 `1`。 |
| B3 | PASS | 实际安装包 bootstrap：263 词、6 单元、`packId=grade9-vol1`、`e2e=false`、`testHook=undefined`，六个音频映射均为本包内 `https://localhost/.../unitN.mp3`。 |
| B4 | PASS | 在最终包内观测到六个单元各自的本地 URL 与 `secureContext=true`；预加载 HTML/JS/CSS 与音频均在包内，无 CDN。 |
| B5 | PASS | 冷启动后 DOM 显示 `leisure`、`第 1 / 263 词`；模式、跟读均关，间隔 `0`；真实 audio 初始 `src=""`、`paused=true`、`playbackRate=1`、`error=null`；`window.__earlyReadingTest=undefined`。 |
| B6 | PASS | 整段念：点击后真实 audio 的源为本地 `unit1.mp3`，`paused=false`，`playbackRate=1`，`readyState=4`，时钟从约 `13.077s` 走到 `13.405s`。 |
| B7 | PASS | 依次点击六个单元并点「整段念」，六个单元均加载对应本地 MP3，`paused=false`，时钟持续前进（详见下表）。 |
| B8 | PASS | 最终包不启用任何应用内 E2E hook，点击「逐词×2」和「跟读」后实际时钟自动推进：`leisure → treatment → nowadays`；`leisure` 是 natural=2 只读一遍不回头，`treatment` 是 natural=1 结束回绕补读；`pausedDuringFollow=false`。 |
| B9 | PASS | 最终包实际点击展开设置、选「2 秒」并验证 `gapOn=2`；逐词流程到 `leisure` 末尾后 audio `paused=true`，连续 43 个采样时钟完全不动（`maxClockDriftSec=0`）；间隔后无任何额外点击/输入，自动切换到 `treatment` 并继续播报；观测暂停时长 `2016ms`（采样口径，定时器目标 2000ms）。 |

### B7：六个单元在最终 APK 中的本地播放

| 单元 | 首词 | 目标起点(s) | 首次观测 currentTime(s) | 随后观测(s) | 实际媒体源 |
|---:|---|---:|---:|---:|---|
| 1 | leisure | 12.600 | 13.0919 | 13.2796 | `unit1.mp3` |
| 2 | raincoat | 8.560 | 9.0186 | 9.2053 | `unit2.mp3` |
| 3 | pollution | 8.640 | 9.1456 | 9.3269 | `unit3.mp3` |
| 4 | Russian | 8.720 | 9.1843 | 9.3709 | `unit4.mp3` |
| 5 | path | 8.860 | 9.4288 | 9.6197 | `unit5.mp3` |
| 6 | missile | 8.880 | 9.3187 | 9.5043 | `unit6.mp3` |

所有观察值都在对应起点之后，且后一次读数大于前一次；表格不是“点击有响应”的替代指标，而是真实 `HTMLAudioElement.currentTime` 前进。

### 跟读与 natural 处理的最终包证据（B8）

在无应用内测试 hook 的最终 APK 上，实际点击跟读后用 CDP 在外部观察真实 audio：

- 首词 `leisure`（natural=2）从头到尾只读这遍，没有回绕重复；
- 进入 `treatment`（natural=1）后，观测到 currentTime 从 `18.542911` 回到 `17.240000`，证明 system 做的是“回绕补读同一词”，不是跳下一个词；
- 期间 `pausedDuringFollow=false`，之后自动到 `nowadays`，最终读数约 `20.50s`；
- 自动切的采样间隔约 50ms，表中的转换观测时间（约 2517ms、5347ms）是“首次看见新词”的时间，不是硬编码固定延时。核心回绕由实际时钟返回和单词变化共同证明。

### 2 秒间隔的最终包证据（B9）

- 真实点击设置里的 2 秒选项，DOM 间隔按钮状态 `gapOn="2"`，模式/跟读开启；
- `leisure` 读完进入间隔后，audio `paused=true`，暂停期间 43 个连续采样 currentTime 均不变，最大漂移 0 秒；
- 首次观测暂停到首次观测恢复为 `2016ms`，与 2000ms 定时器加采样粒度的范围一致；
- 恢复时仍为同一跟读流程：`leisure → treatment`，源仍为 `unit1.mp3`，`resumedPaused=false`，无额外 ADB 点击或控制台命令触发恢复；
- 这说明间隔后自动续播在 Android WebView 可用，也覆盖了用户要求处理的自动播放限制。

## 6. 签名方式与适用边界

- 签名：Android debug 构建，由本机 Android debug keystore 自动签名。
- 证书主体：`C=US, O=Android, CN=Android Debug`，RSA 2048。
- 证书 SHA-256：`30945a897790ae10edaa7228d089d7789cfcd53749b3776d5ca172055c241b5a`
- 证书 SHA-1：`91d9e91406af46976f71dda82f9eb614d92fe01a`
- `apksigner`：**Verifies**；APK Signature Scheme v2 通过，v1/v3 未使用；`zipalign -c 4` 通过。
- 这是调试签名，不是发布签名。适合本次班级自用/旁加载安装；不应把这个证书当作正式发行签名，也不应直接用于应用商店。后续正式 release 需要自己的 keystore，并改构建 Type；本次按用户允许的 debug 方式出包，未改签名体系。

## 7. 哪些是模拟器实测，哪些是源码/静态对照

| 类别 | 内容 |
|---|---|
| **最终 APK 设备实测** | B1–B9 全部通过；全新安装；六单元首词真实音频对象时钟推进；整段念；逐词 natural=2 不回绕、natural=1 回绕；自动翻词；2 秒暂停及自动续播；本地资产 URL；包内无 E2E hook。 |
| **最终 APK 静态/签名实测** | SHA-256、大小、包名、版本、SDK、权限、debug 证书、v2 签名、zipalign；权限无 `INTERNET`、无外部存储。 |
| **前序阶段 A 实测** | 阶段 A 的 18/18 项是在 Android 模拟器（非实体手机）上使用带测试 hook 调试包得到的结果，已单独保存在 [阶段 A 报告](<D:/郁/DeepSeek/artifacts/android-a/阶段A技术验证报告.md>); 不是本次最终包证据，未混写。 |
| **共享代码回归** | 最终 Android 包复用同一 TS core/port/前端 bundle；改响应式 CSS 后桌面端 `npm test` 全过：typecheck、**26/26 单元测试、8/8 Electron E2E、16/16 静态检查**（详见 [阶段 3 报告](<D:/郁/DeepSeek/artifacts/stage3/阶段3完成情况与验证.md>)）。 |
| **源码对照/未做** | 未在实体 Android 手机或其他 Android/WebView 版本实测；未做 release/商店签名；模拟器用 `-no-audio`，所以“声音可闻/音质”未做人工听音，时序结论来自真实 `HTMLAudioElement.currentTime/paused` 连续读数和自动切换，不是仅靠截图。 |
| **离线边界** | 最终 APK 未申请网络权限、设备处于飞行模式且资产均为本包内 URL；没有用另一台物理断网测试机验证，也没有把 `navigator.onLine` 当作离线证据。 |
| **偏好设置** | 阶段 A 的 18 项已验证偏好落应用私有目录并在强停重启后恢复（阶段 B 未修改该代码）；本次最终包不依赖外部存储。 |

没有为 Android 修改 `packages/core` 的核心状态机，也没有替换 `AudioPort`；Android 端未新增桌面版没有的功能。

## 8. 最短验收路径

1. 用 Windows 文件的 SHA-256 确认拿到的 APK 是本报告中的最终包；
2. 手机安装并打开，确认第一屏为 `第 1 / 263 词` 的 `leisure`；
3. 依次点六个单元 +「整段念」，确认六段均播放；
4. 点击「逐词×2」和「跟读」，观察 natural=2 的 `leisure` 不重复、natural=1 的 `treatment` 回绕、随后自动到 `nowadays`；
5. 展开设置，选择 2 秒间隔后重新逐词跟读，观察词间约 2 秒静音并自动续播，无需触摸屏幕；
6. 如需机器复验，直接运行第 4 节的 `verify-android-final.mjs` 命令，应得到 `PASS 9/9 final-APK checks` 并更新 `device-results.json`。

阶段 B 的完整自动验证输出是不可变的最终包实测证据；阶段 A 的资料继续保留供追溯。
