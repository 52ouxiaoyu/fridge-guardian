# 冰箱鲜管家 · Fridge Guardian

> 放进去说一句，快过期提醒你。

一个装在手机上的 **冰箱食物保质期管家**。专治"塞进冰箱深处的好吃的，被忘到过期发霉"。

**一个小问号 · AI 搭把手 · 一个真答案**

---

## 解决的问题

家里常见的场景：买了很多好吃的塞进冰箱，深处的东西看不见、想不起来，等发现时已经过期发霉，只能扔掉。

原因有三层：

1. **买得多** —— 好吃的往冰箱里塞
2. **看不见** —— 塞在深处就想不起来
3. **忘了时间** —— 不记得放几天，想起来已经晚了

普通冰箱不会提醒，手动贴标签又太麻烦。**冰箱鲜管家**用最轻的方式解决：放进去说一句话，剩下的事它来记。

## 主要功能

| 功能 | 说明 |
|---|---|
| 一句话录入 | 说"酸奶 七天"，自动识别食物名和保质期，放入日期自动取当天 |
| 智能解析 | 支持"7天""半天""零天""两个星期""半年""到12月20日""明早8点过期"等说法；认不出的食物按内置保质期默认表处理 |
| 自动倒计时 | 每样食物实时显示还剩几天过期 |
| 三色分档 | 今天必须吃（红）／3 天内（黄）／一周内（绿），一眼知道先吃什么 |
| 多个冰箱 | 主冰箱、冷冻室、老家冰箱分开管，各自统计，互不干扰 |
| 家人共管 | 一个家庭组码，家人的手机看到同一份清单；没网时用同步码手动传 |
| 移出冰箱 | 左滑露出红色按钮，**再点一下**才真的移出（防误删）；忘了操作，过期也会自动移出 |
| 升级不丢数据 | 本地存储 + 原生备份双写，换版本、清缓存都能自动恢复 |

**核心设计原则：只记录"放进去"，不记录"拿出来"。** 操作越少，家人才愿意一直用。

## 下载安装

**方式一：直接下载 APK**

```
https://fridge-guardian-apk.app.workbuddy.host/?sharecode=ZAULH2RWR6
```

或从本仓库下载：[`download-site/冰箱鲜管家-v1.7.apk`](download-site/冰箱鲜管家-v1.7.apk)

> 仓库里的这个 APK 是**公开版，不含语音密钥**。装了它之后语音录入需要自己在「设置」里填一次百度密钥；不带密钥也能用打字录入，其他功能完全一样。

**方式二：自己构建**（见下方"开发"）

> 安装时如提示"未知来源"，需在系统设置中允许本来源安装。仅支持 Android。

## 技术栈

- **界面**：HTML / CSS / 原生 JavaScript（无框架，单页面）
- **打包**：Capacitor 6 → Android APK
- **语音**：APP 内录 AMR 音频 → 百度短语音识别接口（不依赖系统语音服务，各品牌机型行为一致）
- **存储**：`localStorage` + 原生 `SharedPreferences` 双写备份
- **家人共享**：家庭组码 + 云数据库（无账号）；断网时降级为文本同步码

选 Web 技术栈是为了让孩子能自己继续迭代 UI 和逻辑——改完刷新即可看到效果。

## 开发

需要：Node.js 18+、JDK 17、Android SDK（platform 35 / build-tools 35.0.0）

### 第一次在新电脑上跑起来

```bash
# 1. 克隆仓库
git clone https://github.com/52ouxiaoyu/fridge-guardian.git
cd fridge-guardian

# 2. 安装依赖（package-lock.json 已入库，版本固定不会漂移）
npm install

# 3. 告诉 Gradle 安卓 SDK 在哪（此文件不进仓库，必须自己建，否则报 SDK location not found）
echo "sdk.dir=$HOME/Library/Android/sdk" > android/local.properties

# 4. 放一份语音密钥（不进仓库，见下节；没有也能跑，只是语音不可用）
cp www/js/asr-key.example.js www/js/asr-key.js

# 5. 同步前端资源并构建
rsync -a --delete www/ android/app/src/main/assets/public/
cd android && ./gradlew assembleDebug

# 产物：android/app/build/outputs/apk/debug/app-debug.apk

# 6. 装到手机（数据线连上、屏幕解锁）
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

> 本项目**不用** `npx cap sync`：它在本环境会被安全策略拦截，还会重建 `capacitor-cordova-android-plugins` 导致构建失败。直接把 `www/` rsync 到 `android/app/src/main/assets/public/`，效果等价且可控。
>
> `adb install` 若中途断开（报错后退出码 143），改用 `adb push 到 /data/local/tmp/ 再 adb shell pm install -r` 更稳。

### 语音密钥（不进仓库）

`www/js/asr-key.js` 已被 `.gitignore` 排除，所以从仓库 clone 下来**没有这个文件**，直接点「点击录入」会说没有可用密钥。两种补法，任选其一：

1. **改文件**：`cp www/js/asr-key.example.js www/js/asr-key.js`，把 AK / SK 填进去，重新打包
2. **不改代码**：装好 APK 后在 APP 右上角「设置」里填一次，密钥存本机，之后一直有效

密钥去哪拿：百度智能云控制台 → 语音技术 → 短语音识别 → 创建应用。免费额度够家庭用，需实名认证。

### 换一台电脑继续开发

除了上面六步，只有两样东西不在仓库里，需要自己带过去：

| 东西 | 原因 | 处理 |
|---|---|---|
| `www/js/asr-key.js` | 含私人密钥，故意不入库 | 从旧电脑复制，或在 APP 设置里重填 |
| `dist-private/` 里的含密钥 APK | 同上 | 要用就手动拷贝，别放公开位置 |

手机上的食物清单存在手机本机，跟换电脑无关；换手机前先在 APP 里用家庭组码或同步码导一份。

## 项目结构

```
fridge-guardian/
├── www/                     # 前端源码（唯一需要改的地方）
│   ├── index.html
│   ├── css/style.css
│   ├── js/app.js            # 核心逻辑：解析 / 分级 / 多冰箱 / 语音
│   ├── js/cloud.js          # 家庭组码同步
│   ├── js/asr-key.example.js  # 语音密钥模板（真实的 asr-key.js 不入库）
│   └── logo.png
├── android/                 # Capacitor 生成的原生工程
│   └── app/src/main/java/com/getcapacitor/myapp/VoiceInputPlugin.java  # 录音 / 语音原生通道
├── download-site/           # 下载页（含公开版 APK，无密钥）
├── dist-private/            # 含密钥的私有安装包（不入库）
├── capacitor.config.json
└── package.json
```

## 保质期默认表

没说天数时，按内置规则给默认值（单位：天）：

牛奶 7 · 酸奶 7 · 剩菜 3 · 鸡蛋 30 · 香蕉 5 · 苹果 15 · 面包 5 · 蛋糕 3 · 青菜 5 · 西红柿 7 · 黄瓜 7 · 猪肉 3 · 鸡肉 3 · 鱼 2 · 豆腐 3 · 西瓜 7 · 葡萄 7 · 草莓 3

这张表由孩子查资料制定，也可以按自己家的习惯改。

## 说明

- 本作品参加第三届"爱创造·盈未来"PBL 项目化智造大赛（2026 年盈丰小学"学创"校园科技节）
- 安全合规：全程无明火、无危险化学品、不接触 220V 电路
- 语音识别在 APP 内录音后上传百度识别，需在「设置」里填一次 API Key / Secret Key（免费额度够家庭使用）；未填时也可直接打字，功能完全一致
- 本仓库**不含任何 API 密钥**：密钥文件 `www/js/asr-key.js` 已加入 `.gitignore`，请自行申请并本地配置

## License

MIT
