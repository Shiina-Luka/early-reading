# Android 阶段 A：技术验证报告

日期：2026-12-19（Asia/Shanghai）

## 结论

**阶段 A 通过。** 在用户启用本机 Windows 虚拟化并重启后，WHPX Android 模拟器成功启动；最终阶段 A 调试 APK 装在模拟器内，在飞行模式下用 ADB 原生触摸和 WebView 真实音频时钟完成验证，最终脚本 **18/18 项检查通过，并连续两次完整通过**。

- 本轮只完成阶段 A；**阶段 B 尚未开始，等待用户确认**。
- 本报告所附 APK 是 **debug 签名、带 E2E 只读测试接口的阶段 A 验证包**，用于安装复验，不是阶段 B 发布包。
- 没有修改 `packages/core` 或 `packages/audio/src/port.ts`。Android 只增加壳、Bootstrap/资源桥、原生自动播放设置和窄屏样式。

## 1. 阶段 A 调试 APK

| 项目 | 结果 |
| --- | --- |
| 阶段 A APK | `artifacts/android-a/EarlyReading-Android-StageA-debug.apk` |
| Gradle 原始产物 | `apps/android/android/app/build/outputs/apk/debug/app-debug.apk`（与交付副本同哈希） |
| 文件大小 | 31,740,580 字节 |
| SHA-256 | `74c80c7af26c1b9c17e8a387e337f66fd41649077b815d707c84efff9adde8a8` |
| 设备上拉回副本 | `artifacts/android-a/device-installed.apk`，同一 SHA-256 |
| 包名／应用名 | `com.classroom.earlyreading`／英语早读 |
| 版本 | versionCode 1，versionName 1.0 |
| SDK | minSdk 26，targetSdk 37，compileSdk 37 |
| 签名 | Android Debug 证书 `C=US, O=Android, CN=Android Debug`；`apksigner` 验证 v2 通过；**不是发布签名** |
| 权限 | 无 `INTERNET`；仅有应用自用的 `DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`；无外部存储权限 |
| 隐私开关 | `android:allowBackup="false"` |
| 测试接口 | `android-build-info.json` 的 `e2eTestHook: true`；仅阶段 A 调试包启用，阶段 B 发布构建必须重建为 `false` |

内嵌资源包仍是 `grade9-vol1`：263 词、6 单元、六段规范化命名 MP3；`sourceVocabSha256=d4109e19…74ed`，`sourcePackSha256=f9612550…e70`，与阶段 1/3 冻结资源相同。无 `UNIT_AUDIO`、无内嵌 base64。

## 2. Android 实现范围

| 位置 | 作用 |
| --- | --- |
| `apps/android/web/android-bridge.ts` | Android 宿主桥：从构建时注入的 `pack/vocab` 生成同一个 `BootstrapPayload`，用 `document.baseURI` 构造 `./packs/grade9-vol1/${unit.audio}` 的本地 `https://localhost/...` 地址；继续复用桌面 renderer 与 `HtmlAudioAdapter` |
| `apps/android/android/app/src/main/java/com/classroom/earlyreading/MainActivity.java` | 在 `super.onCreate()` 后调用 `WebSettings.setMediaPlaybackRequiresUserGesture(false)`，把自动播放设置固定到 Android 原生 WebView；仅 debug 构建打开 WebView 调试 |
| `apps/android/android/app/src/main/AndroidManifest.xml` | 删除 `INTERNET` 权限，`android:allowBackup="false"`；保留 Capacitor 本地资源访问所需组件 |
| `capacitor.config.json` | Capacitor 9.2.0 工程配置：appId/acme、`webDir=apps/android/www`、Android 工程位于 `apps/android/android` |
| `scripts/build-android.mjs` | 先复用桌面 esbuild；把 Bootstrap（263 词、6 单元、是否启用测试接口）和桥脚本注入现有页面；复制整套资源包；不维护第二套业务逻辑 |
| `apps/desktop/src/style.css:99-123` | 仅在文件末尾追加 `@media(max-width:760px)` 窄屏覆盖，原桌面 CSS 作为前缀逐字符保留；未改任何桌面规则 |
| `scripts/verify-android.mjs` | 开发期真机/模拟器验收脚本；ADB 原生 tap、WebView DevTools 只读快照、资源/权限/哈希、计时和证据保存；不是 APK 运行时代码 |
| `package.json`、`package-lock.json`、`apps/android/android` 原生工程 | Capacitor 9.2.0 依赖、构建脚本和标准 Android Gradle 壳 |

**架构边界保持：** `packages/core`（状态机、`WordLoop`、布局、偏好）和 `packages/audio/src/port.ts` 没改；`HtmlAudioAdapter`（pending seek、`playRequestId`、epoch 防护）继续原样使用。Android 仅换宿主和音频地址来源，新增 `MainActivity` 自动播放开关及窄屏样式。

## 3. 实际验证环境与方法

| 项目 | 实际值 |
| --- | --- |
| 机器 | Windows 11 本机，Intel i5-10400F；用户已启用虚拟化并重启，`HypervisorPresent=True`，WHPX usable |
| 设备 | **Android 模拟器** AVD `EarlyReading_API30`，序列号 `emulator-5554` |
| Android | Android 11 / API 30，x86_64，安全补丁 2021-08-05 |
| 屏幕 | 物理 1080×1920，density 420；WebView 屏幕 bounds `[0,63][1080,1794]`，页面视口 412×660 CSS px、DPR 2.625 |
| 启动参数 | `emulator -avd EarlyReading_API30 -no-window -no-boot-anim -gpu swiftshader_indirect -feature -Vulkan -no-snapshot -cores 2 -memory 2048`（WHPX，不再软件 TCG） |
| APK 安装 | `adb install -r` 安装成功；`pm path` 指向 `/data/app/.../base.apk`；安装副本哈希等于源 APK |
| 测试方式 | `scripts/verify-android.mjs --serial emulator-5554 --install artifacts/android-a/EarlyReading-Android-StageA-debug.apk --offline --out artifacts/android-a/device-results.json` |
| 自动播放离线 | 脚本把系统飞行模式设 1；开启 APK 的调试读数接口；用 `adb shell input tap` 发**真实触摸**，不调用页面点击 |
| 断言来源 | `window.__earlyReadingTest.snapshot()` 的播放状态、`HTMLAudioElement.currentTime/isPaused/playbackRate/sourceKey`、DOM 位置、localStorage、ADB `run-as`/文件列表/哈希 |

最终证据：`artifacts/android-a/device-results.json`（约 55 KB，逐项 18 个 check 和六场景时间序列），日志 `artifacts/android-a/device-verification.log`。最终一次运行：UTC 07:47:57–07:49:05，`passed=true`；桌面/脚本等附加项不含在该 18 项内。

**判定边界：** 所有运行时通过项均为 **Android 11 模拟器**，不是实体手机。音频“静音”证据是 WebView 音频元素暂停、`isPaused=true` 且 `currentTime` 不变，未做扬声器/麦克风声学采集。其余如签名、权限、资源打包、CSS、普通桌面回归为静态或桌面自动化对照。

## 4. 阶段 A 五项验收结果

| 用户验收项 | 结果 | Android 实测证据（最终一次运行） |
| --- | --- | --- |
| ① 点词播放、整段念 | **通过** | `R1–R5`：默认 263 词/6 单元；`R5` 整段念后 `sourceKey=1, playing=true`，时钟 13.2689→13.706；`P1/P2` 六个逻辑单元点词全部 `playing=true, sourceKey=1..6`：U1 leisure 12.6 首次观测 13.0602，U2 raincoat 8.56→9.0269，U3 pollution 8.64→9.1345，U4 Russian 8.72→9.1535，U5 path 8.86→9.456，U6 missile 8.88→9.358；首次快照偏移 433–596 ms（含轮询延迟） |
| ② 逐词×2：`natural=2` 只读一遍，`natural=1` 回绕补读 | **通过** | `N1/N2` 播放方式2、U1 跟读：`seenWordsPlayed={leisure:1,treatment:2,nowadays:1}`。leisure=`natural=2`，只一遍（无需补读）后自动到第2页 treatment；treatment=`natural=1`，`played` 1→2、时钟回绕到其起点17.24附近再读一遍；随后自动到第3页 nowadays，`played=1`。`waitFor` 最终清空，无重复多读 |
| ③ 换词间隔 2 秒真实静音 | **通过（WebView 音频状态）** | `G1/G2/G3`：从首次观察到暂停到首次恢复播放 **2003 ms**；暂停期间 62 个样本 `hasGapTimer=true, isPaused=true, playing=false`，`currentTime` 在 15.504685 秒，最大漂移 0，页面仍停第1页；间隔满后**无额外触摸**自动恢复为第2页 treatment，`playing=true, sourceKey=1, currentTime=17.2519`。不是只延迟 UI：底层 Audio 元素的播放时钟在暂停期间完全不动 |
| ④ 跟读自动翻词不中断 | **通过** | `N1/N2`：从 U1 第1页 leisure 开始，经补读后自动第2页 treatment，再自动第3页 nowadays；全程 `follow=true, playMode=2, playing=true, isPaused=false`（补读中回绕同词但时钟继续，未停播）；结束后 `N2` 再按空格停止，状态 `follow=false, playing=false, currentTime≈0`。`G3` 还证明 2 秒间隔后的自动续播不经用户手势 |
| ⑤ 不依赖外部存储，APK 内资源可读 | **通过** | `I1` 设备安装 APK 与交付源 APK 同哈希 74c80c…；`I2` 运行时请求权限为空、manifest 无 INTERNET/外部存储；`R2` 六个地址均为 `https://localhost/packs/grade9-vol1/audio/unit1..6.mp3`（各一次 audio 段）；`R1/R4` 读出 263 词6单元；上述实际播放全部用这些本地资源，飞行模式下完成。不是“读 D: 文件”或复制到外部存储 |

补充通过项：`R3` 页面 `https://localhost/`、`secureContext=true`；`R4` 启动初始态 `unit=all, page=1, perPage=1, playMode=1, playing=false, currentTime=0`；`I1/I2`、`N1/N2`、`G1/G2/G3`、`S1/S2`、`F1/F2` 共 18 个 check 全部 PASS。

## 5. 两个 Android 风险的处理结果

### 5.1 自动播放限制：已原生设置并实测生效

- 原生 `MainActivity.java:17-21` 显式 `setMediaPlaybackRequiresUserGesture(false)`；Capacitor 9 的 Bridge 自身也有该设置，这里再固定一次防止壳升级漂移。
- Android 实测中所有启动动作均由 `adb shell input tap` 真实触摸触发；之后 `N1/N2` 的跨词自动翻页、`G3` 的 2 秒间隔后自动恢复，均无后续点击/按键，`playing=true`。
- `N1/N2` 最终时间线（节选）：leisure page1 `playing=true` → treatment page2 `playing=true` → treatment `played=2` 回绕 `currentTime=17.24` → nowadays page3 `playing=true`。这直接验证了自动翻词不因 Android 用户手势策略被拦截。

### 5.2 seek 精度：现有 pending seek + epoch 防护在这台模拟器上足够

没有改 `HtmlAudioAdapter`，也没有加入纠正性 re-seek。`S1/S2` 在播放中调用 `window.__earlyReadingTest.seekAudio()`（内部走真实 `AudioPort.seek`，不是直接赋值）四次：

| 目标 currentTime | 立即读回 currentTime | 立即误差 | 约120ms后 currentTime | 相对目标偏差 | 实际经过 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 30.123 | 30.123 | 0 ms | 30.162523 | +39.523 ms | 121.9 ms |
| 55.555 | 55.555 | 0 ms | 55.588202 | +33.202 ms | 121.6 ms |
| 90.234 | 90.234 | 0 ms | 90.279728 | +45.728 ms | 121.2 ms |
| 125.678 | 125.678 | 0 ms | 125.720801 | +42.801 ms | 121.3 ms |

- 四次 `playingImmediate=true, playingLater=true`，立即读回误差 **0 ms**；等待约 120 ms 后音频时钟继续前进（未截断/未跳回）。
- 把实际等待耗时计入后，脚本计算的最大 timing-adjusted 偏差为 **88.398 ms**，低于用户给的 **150 ms** 阈值；`worstImmediateMs=0`，`correctiveReseekNeeded=false`。
- **结论：不需要纠正性 re-seek；保留 pending seek + epoch 防护即可。** 测量为 WebView 音频时钟状态，不是录下的声波；仍建议阶段 B 在最终 APK 做相同脚本复验。

## 6. 离线、私有偏好和资源不可变性

- **纯离线/资源内置：** final APK manifest 仅自用 DYNAMIC_RECEIVER 权限，无 INTERNET、无 READ/WRITE_EXTERNAL_STORAGE；`android:allowBackup=false`。`--offline` 时 `airplaneMode=1`，页面仍以 `https://localhost/` 加载，六段本地资源实际播放成功。资源来自 APK 的 `assets/public/packs/grade9-vol1`（Capacitor 本地 asset loader），没有 D: 路径、没有外部存储请求、没有 CDN/网络调用。设置页/字体/图标均为内置。
- **偏好私有目录：** `F2` 通过 `adb shell run-as com.classroom.earlyreading pwd` 得 `/data/user/0/com.classroom.earlyreading`；`find app_webview` 找到 `app_webview/Default/Local Storage/leveldb/000003.log` 等 Chromium 私有文件。没有写 APK 安装目录、sdcard 或原始资源目录。
- **偏好重启恢复：** `F1` 真实触摸开启逐词×2（playMode2）并选间隔3秒，localStorage 中 `morningVocab` 含 `"playmode":2,"wordGap":3`；等待落盘后 `am force-stop` 杀进程再 `am start`，无清除数据，重启快照 `playMode=2, state.wordGap=3, follow=false, playing=false, sourceKey=null`，偏好确从私有存储恢复。
- **时序说明（非阻断）：** Android WebView 的 localStorage 写入是 Chromium 异步提交。调试中刚点击完立刻 `force-stop` 曾只保住较早的 playMode 而丢失最后一次 wordGap；脚本在最后设置后等待 2 秒再强杀，最终通过。正常使用/正常退后台会提交；极端“点完瞬间被强杀”可能丢最后一次设置，这是残余风险，本阶段未通过 native 同步存储规避（那会改动超出“只换壳和适配器”的范围）。证据 JSON 的 `scenario.preferences_private` 同时记录 `stored`、`storedAfterWait` 和 `restored`。
- **APK 内容不可变：** 验证前后 artifact APK、Gradle 原始产物、安装副本 SHA-256 完全相同，`device-results.json` 的 `I1` 记录。每次运行只启动/清应用数据，不改 APK 或 `resources/packs`。

## 7. 本轮发现并已处理的问题

1. **Android 本地音频 URL 重复 `audio/`：** `unit.audio` 已是 `audio/unit1.mp3`，首版桥又加一层导致 `.../audio/audio/unit1.mp3`。已修 `android-bridge.ts:28`，最终六地址正确且实际可播。此事只改 Android bridge，未改 core/port/资源。
2. **窄屏顶栏在 412px 视口横向裁切：** 首张模拟器截图部分控件只露右侧/文字竖折；在 `style.css` 末尾增加≤760px 覆盖后截图 `emulator-screen-mobile-layout.png` 中标题、主题、全屏、翻页/连续、页码、播放模式、跟读、设置均完整可点。桌面 CSS 原前缀及全部 8 条 Electron E2E 保持通过。
3. **验证脚本的坐标系问题（非应用缺陷）：** Android WebView 位于状态栏下方63px，页面 rect 是视口坐标；初版脚本直接用屏幕 `adb input tap` 导致点到邻居按钮。改用 `uiautomator dump` 的 WebView bounds 作原点后，全部真实点击命中。
4. **验证脚本的两处竞态：** 恢复播放后 UI 翻页发生在本帧之后的下一 tick，以及偏好刚写入即强杀。已按真实时序修正断言（恢复后等待页码到第2页；偏好等待2秒落盘），没有修改生产音频逻辑。

## 8. 复验命令

环境：Windows + JDK21（`D:\JDK\jdk-21.0.11`）+ Android SDK（platform-tools、build-tools 37.0.0、platforms android-37、WHPX 可用），本机已安装 npm 依赖。

```powershell
# 启动已创建的模拟器（当前机器，需 WHPX 可用）
D:\Android\emulator-36.5.10\emulator\emulator.exe -avd EarlyReading_API30 -no-window -no-boot-anim -gpu swiftshader_indirect -feature -Vulkan -no-snapshot -cores 2 -memory 2048

# 另开终端，等 boot_completed=1 后运行全部 18 项
D:\JDK\node.exe scripts/verify-android.mjs --serial emulator-5554 `
  --install artifacts/android-a/EarlyReading-Android-StageA-debug.apk `
  --offline --out artifacts/android-a/device-results.json
```

本轮最终运行输出：`PASS 18/18 checks -> D:\郁\DeepSeek\artifacts\android-a\device-results.json`，退出码 0。阶段 A 产物可直接 `adb install -r artifacts/android-a/EarlyReading-Android-StageA-debug.apk`，但含测试读数接口，不是最终给班级安装的包。

构建命令（本轮实际使用；环境变量清掉宿主继承的 `ELECTRON_RUN_AS_NODE`）：

```powershell
$env:JAVA_HOME='D:\JDK\jdk-21.0.11'
$env:ANDROID_HOME='D:\Android\sdk'
$env:ANDROID_SDK_ROOT='D:\Android\sdk'
$env:ELECTRON_RUN_AS_NODE=$null
D:\JDK\node.exe D:\JDK\node_modules\npm\bin\npm-cli.js run android:apk:stage-a
# 产物 apps/android/android/app/build/outputs/apk/debug/app-debug.apk
# 阶段 A 记录副本 artifacts/android-a/EarlyReading-Android-StageA-debug.apk
```

## 9. 桌面回归与产物清单

- 修改窄屏 CSS 后重跑 `npm test`：TypeScript 0 错；单元 26/26；Electron E2E 8/8；静态 16/16；退出码0。日志 `artifacts/android-a/desktop-regression.log`。静态 CSS 检查更新为“原桌面 CSS 前缀逐字符保留 + 仅末尾追加窄屏 @media”，其他词表/哈希/无绝对路径/无内嵌音频/无远程引用等检查保持通过。
- `artifacts/android-a/device-results.json`：最终真机（模拟器）逐项证据与完整快照时间线。
- `artifacts/android-a/device-installed.apk`：从模拟器拉回的安装副本，与交付 APK 同哈希。
- `artifacts/android-a/device-verification.log`：最终 PASS 记录；`artifacts/android-a/desktop-regression.log`：桌面回归。
- `artifacts/android-a/emulator-screen-initial.png`：修窄屏前；`emulator-screen-mobile-layout.png`：修后。
- `artifacts/android-a/stageA-status.json`：本轮机器可读状态。
- 早期无虚拟化时的失败模拟器日志和下载的 emulator zip 不是本轮结论的证据，可清理；不参与 APK、测试或运行。

## 10. 待用户确认后才进行的阶段 B

当前已停在阶段 A 结束：**没有生成最终发布 APK，没有改签名策略，没有开始阶段 B。** 用户确认阶段 A 后，阶段 B 计划：基于同一代码重建 `e2eTestHook=false` 的 release/debug 安装包、明确签名与密钥保管（不在仓库留发布密钥）、给最终 APK 路径/构建命令/安装步骤，并在当前模拟器复验最终包和列出模拟器/源码对照。阶段 B 仍需保持：不新增录音/评分/搜索，不触碰 core/port 业务逻辑，不引 CDN/网络权限。
