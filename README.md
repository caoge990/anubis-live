# Anubis Live · 链上实时脉搏

一个**本地运行、只读、主程序零第三方依赖**的 Anubis Chain 实时数据面板，包含**桌面版**与**手机版**，默认使用更具科技感的 Command Deck 主题，并可一键切换到暖色亮色主题。数据源以 [AnubisScan](https://anubisscan.io/) 为参考，结合 Anubis RPC 直接读取链上合约储备与 Swap / Sync 事件，实时展示：

- Anubis 主网：区块高度、TPS、出块间隔、Gas 价格、网络利用率、累计 / 今日交易、地址数、30 天交易活跃度、RocketSwap TVL、最新区块与最新交易。
- 六个代币的 RocketSwap 主池：**AiLGNS、LGNS** 作为核心主池以超大字号的实时价格重点展示，**gLGNS、fLGNS、GD、RM** 以紧凑卡片展示；点击可查看 24h 成交额、流动性、FDV、持币地址、主池储备与价格走势。
- 手机版 `/mobile`：聚焦链上数据与代币监控，采用单列大字号布局，并提供代币详情底部抽屉。
- **Anubis 公链排名**：按 TVL、稳定币市值、24h / 7 日 DEX 成交额、24h 费用和 DeFi 协议收录数 6 个条件，展示 Anubis 在 DeFiLlama 收录公链中的位置、Top 20 榜、相邻名次差距与 Top 10 门槛。

> 页面仅展示数据，不连接钱包、不托管资产、不发起交易，也不构成投资建议。

> **GitHub Pages 在线快照**：<https://caoge990.github.io/anubis-live/>（手机 <https://caoge990.github.io/anubis-live/mobile/>）  
> GitHub Pages 不能运行 Node 后端，因此这里展示的是 GitHub Actions 定时采集生成的**静态快照**，不是完整的 SSE 实时服务；需要实时推送时仍请运行本地或自建 Node 服务。

## 预览

![Anubis Live 仪表盘](docs/dashboard.png)

![Anubis 公链排名](docs/rankings.png)

![代币详情](docs/token-detail.png)

<img src="docs/mobile.png" alt="Anubis Live 手机版" width="360" />

<img src="docs/mobile-detail.png" alt="手机版代币详情" width="360" />

截图仅作界面预览，实际数值会随链上数据实时变化。

## 快速开始

环境要求：Windows / macOS / Linux，**Node.js ≥ 20**（当前已在 Node.js 26 上验证）。不需要 `npm install`。

### 方式一：双击启动

双击 [start.cmd](start.cmd)。脚本会启动本地服务并自动打开浏览器。

### 方式二：命令行

```bash
cd E:\deepseekfiles\anubis-live
npm start
# 或
node server/index.js
```

启动后访问：

- 桌面版：**http://127.0.0.1:8787**
- 手机版：**http://127.0.0.1:8787/mobile**

手机浏览器访问根路径 `/` 时会自动跳转到 `/mobile`；手机版右上角的「桌面版」可返回完整桌面视图。

页面默认是科技主题（`tech`）；可通过顶部主题按钮在科技 / 亮色之间切换，选择会保存在浏览器 `localStorage`。也可在 URL 中加 `?theme=tech` 或 `?theme=light` 直接指定（例如 `/?theme=tech`、`/mobile?theme=light&poll=1`），之后仍可用按钮切换。旧参数 `?theme=dark` 会兼容映射到科技主题。

首次启动会从链上回填 24 小时主池日志，通常需要 **1–3 分钟**；期间页面会显示同步进度并逐个补齐代币历史。之后只要服务在运行，数据每 10 秒自动更新。再次启动时，如果 `data/cache.json` 未超过 6 小时（`resumeMaxAgeMs`），服务只会增量扫描空缺区块，数秒到数十秒即可恢复。

### 常用环境变量

```powershell
# 改用其他端口
$env:PORT = "8788"; node server/index.js

# 允许局域网 / 手机访问（Windows 防火墙需放行端口）
$env:HOST = "0.0.0.0"; node server/index.js

# 使用不同的配置文件或缓存文件
$env:ANUBIS_LIVE_CONFIG = "D:\my-config.json"
$env:ANUBIS_LIVE_CACHE = "D:\my-cache.json"
```

以 `HOST=0.0.0.0` 启动时，控制台会打印本机局域网地址，例如 `http://192.168.1.23:8787/mobile`；手机与电脑在同一局域网时直接打开该地址即可。

也可以直接双击 [start-lan.cmd](start-lan.cmd) 以局域网模式启动，无需手动设置环境变量。手机版会自动检测移动设备 UA 并进入 `/mobile`。该模式会监听局域网网卡，请在可信网络中临时使用。

### 方式三：公网访问（不在同一 Wi-Fi）

双击 [start-public.cmd](start-public.cmd)，或运行：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-public.ps1
```

脚本会启动只监听 `127.0.0.1:8787` 的主程序，并通过 **Tunnelmole** 建立一条到公网的 HTTPS 出站隧道。不需要路由器端口映射，不需要手机与电脑在同一 Wi-Fi，也不会把 8787 端口直接暴露到局域网。启动成功后控制台会打印：

- **手机公网地址**：`https://<随机子域>.tunnelmole.net/mobile?poll=1`
- **通用入口**：`https://<随机子域>.tunnelmole.net/?poll=1`（手机 UA 会跳到手机版，桌面 UA 保持桌面版）
- 地址同时写入 [logs/public-url.txt](logs/public-url.txt)（运行时生成；停止后删除）

公网入口带 `?poll=1` 时会立即使用每 15 秒拉取一次快照的「自动刷新」模式；公网上不带该参数时仍会先尝试 SSE，若 8 秒内未连上则自动切换到同样的轮询模式，不会卡在「连接中」。本机默认入口仍使用 SSE「实时」模式。公共隧道下状态胶囊显示为「自动刷新」属于正常现象。

停止方式：在启动窗口按 `Ctrl+C`，或双击 [stop-public.cmd](stop-public.cmd)。后者只停止由 `start-public` 记录的本地服务与隧道进程，不会动其它服务。如果启动脚本检测到 8787 上已经有 Anubis Live，会直接复用它；此时 `stop-public.cmd` 不会去停止这个外部启动的服务。

> 公网地址是免费临时隧道，每次重启都会变化，不保证可用性；拿到链接的任何人都能打开这个只读看板，访问流量会经过第三方隧道服务。不要依赖它承载隐私数据或需要身份验证的内容；如需固定域名、访问控制或更高可用性，请使用 Cloudflare Named Tunnel + Access、自建反向代理或带鉴权的托管方案。
>
> 主程序仍然没有第三方运行依赖；只有这个可选的公网隧道助手使用了项目 `tools/` 中附带的 Tunnelmole 客户端与 Node.js。需要换端口时，可在启动前设置 `$env:PORT`（默认 8787）。

### 方式四：GitHub Pages 静态快照（已部署）

- **桌面版**：<https://caoge990.github.io/anubis-live/>
- **手机版**：<https://caoge990.github.io/anubis-live/mobile/>（手机 UA 访问根路径会自动跳转）
- **源码仓库**：<https://github.com/caoge990/anubis-live>

GitHub Pages 只能托管静态文件，不能长时间运行 `server/index.js` 的采集器、SSE 或 API。因此仓库内的 [pages.yml](.github/workflows/pages.yml) 在每次 push、手动触发以及每 30 分钟的定时任务中依次执行：`npm test` → `node scripts/update-rankings.mjs` → `node scripts/build-pages.mjs` → 上传并部署 Pages artifact。

`scripts/build-pages.mjs` 会复用正在运行的本地服务（或在临时端口自动拉起一个 `server/index.js` 等待预热），抓取完整 `/api/snapshot` 与 `/api/rankings`，然后生成 `dist/`：把页面资源改写到仓库子路径 `/anubis-live/`，写入静态 `api/snapshot.json`、`api/rankings.json` 与 `static-config.js`。静态页面的 `static-shim.js` 会把前端对 `/api/*` 的请求映射到对应 JSON、把手机 UA 从根路径转到 `mobile/`，并切换到不依赖 SSE 的静态分支。页面顶部会标出「GitHub Pages 静态快照 · 数据时间」，状态胶囊显示「静态快照」，不会自动轮询或冒充实时服务。

本地生成静态包可运行 `npm run pages:build`（输出到 `dist/`，默认部署基路径 `/anubis-live/`，可通过 `PAGES_BASE_PATH` 覆盖）。GitHub Actions 的 `schedule` 是 UTC cron，且可能延迟；按照 GitHub 规则，公共仓库超过 60 天没有活动可能停用定时工作流，可在 Actions 页面手动 `Run workflow`，或重新 push 触发部署。

> 静态快照的刷新频率取决于 GitHub Actions 调度，不是每 10 秒实时更新。若需要真正实时与每 10 秒采集，仍需运行本地 Node 服务（可选配合上方的隧道），或把该 Node 服务部署到可长期运行后端的主机平台。

## 页面说明

- **代币主池监控（桌面版）**：AiLGNS 与 LGNS 双主卡置顶，实时价格使用超大号等宽数字，旁边显示 24h 涨跌；其他四个主池以紧凑卡片展示。
- **代币详情**：点击任意代币卡片查看 1H / 6H / 24H 价格走势、24h 高低、成交额、流动性、FDV、持币地址、总供应量、主池储备与池子地址。池子地址可一键复制。
- **实时链上脉搏**：可切换 TPS / Gas 利用率 / 出块间隔，图表随新样本自动推进。
- **最新区块 / 最新交易**：每 10–20 秒刷新；新增行带高亮动画。
- **暂停 / 继续**：暂停期间冻结页面更新（后台仍在采集）；继续时重新获取最新快照。
- **公链排名**：已前移到代币主池监控之前：桌面版位于核心指标之后、代币主池之前；手机版位于「链上数据」之后、代币监控之前。标题旁与榜单内均标注数据来源 DeFiLlama 并附外链；点击任一排名条件即可切换 Top 20 榜单，Anubis 始终高亮。
- **排名详情**：每个条件展示 Anubis 的当前数值、排名百分位与并列数；「上一名 / 下一名」卡片显示相邻公链的排名、数值与差距，另给出 Top 10 门槛及 Anubis 距离门槛还差多少。

### 主题切换

- 默认「Command Deck」科技主题：深海蓝黑背景、青蓝霓虹主色、紫色辅助光、HUD 角标、顶部能量扫描线与科技感网格；桌面版与手机版共用一套语义颜色变量。
- 顶部主题按钮可在科技主题与暖色亮色主题之间切换；`theme-init.js` 在样式表前同步解析 `?theme=` / `localStorage`，避免刷新时先闪错主题。关闭 JavaScript 时保持 HTML 的科技默认值。
- 主题切换会同步更新页面背景、卡片、图表、代币弹窗 / 抽屉、滚动条与浏览器 `theme-color`；两套主题使用相同的数据、布局与交互，不改变链上采集和数字格式口径。
- 公链排名中的美元紧凑值使用 `K / M / B / T`：**K = 千（thousand）**、**M = 百万（million）**、**B = 十亿（billion）**、**T = 万亿（trillion）**。排名区始终显示「单位说明」与示例 `$33.87B = $33,870,000,000`，悬停数值仍可看完整美元金额。

### 手机版

- 从手机访问根路径会自动进入 `/mobile`，也可在桌面版右上角点击「手机版」预览。
- 手机版只保留两条主线：**链上数据**（实时 TPS、区块高度、Gas、网络利用率、平均出块、今日 / 累计交易、地址数、RocketSwap TVL 与实时脉搏图）和**代币监控**（核心主池 AiLGNS、LGNS + 其他主池）。
- 点击代币卡片会从底部弹出详情抽屉，显示 24h 走势、成交额、流动性、FDV、持币地址、总供应量、合约与池子储备。
- **实时与自动刷新**：本机/局域网默认通过 SSE 显示「实时」；公网链接带 `?poll=1` 或 SSE 8 秒内无法建立时，自动切换为每 15 秒拉取快照，状态显示「自动刷新」。桌面版与手机版行为一致。

### 公链排名口径

| 条件 | DeFiLlama 数据接口 | 说明 |
| --- | --- | --- |
| TVL | `GET /v2/chains` | 公链 TVL 榜口径；仅统计数值为正的链 |
| 稳定币 | `GET stablecoins.llama.fi/stablecoinchains` | 该链稳定币流通市值（`peggedUSD`） |
| DEX 24h / 7d | `GET /overview/dexs/{chain}` | 逐链获取官方链级成交额，不直接把各协议的跨链成交额相加，避免重复计数 |
| 费用 24h | `GET /overview/fees/{chain}` | DeFiLlama Fees 口径的链级费用 |
| 协议收录数 | `GET /protocols` | `chains` 中包含该链的已收录协议条目数（不论 TVL 大小） |

- 排名由服务端对 DeFiLlama 免费 API 数据实时重算，不是 DeFiLlama 官方榜单；每个条件的收录范围和正值口径不同，因此分母不同（页面会显示 `#排名 / 上榜公链数`）。
- 每项详情包含 `anubis.percentile`（前百分之几）、`anubis.tiedCount`（并列数量）、`anubis.previous` / `anubis.next`（上一名 / 下一名及其数值）与 `anubis.top10`（第 10 名门槛）；页面同时标注数据来源与更新时间。
- 服务端每 30 分钟刷新一次排名并写入 `data/rankings.json`；重启时先立即使用缓存，超过 45 分钟则在后台重新采集。首次没有缓存时全量采集 DEX / Fees 的逐链数据约需 1–2 分钟，期间页面会显示加载状态。
- 需要单独刷新排名缓存时运行 `npm run rankings:update`。排名仅用于数据参考，不构成投资建议。

### 数字格式

- 价格：`≥ $1` 固定两位小数（如 `$81,361.34`）；`$0.01 – $1` 固定四位小数（如 `$0.1268`）；更小价格自动增加小数位。
- 美元金额：重点位置显示全量千分位格式（如 `$4,716,232.05`、`$194,012,840,810.94`），紧凑位置使用固定两位小数的 `K / M / B / T` 格式（如 `$833.23K`、`$33.16M`）。
- 百分比统一两位小数，负数使用正式减号 `−`，并保留 ▲ / ▼ 方向标记。
- 整数金额、区块高度、交易数、持币地址使用千分位分隔符；TPS、Gas、网络利用率、出块间隔统一两位小数。
- 所有格式化规则集中在 `public/format.js`，桌面版与手机版共用，避免两端口径不一致。

## 数据来源

| 数据 | 来源 | 说明 |
| --- | --- | --- |
| 区块、TPS、Gas 利用率、主池储备 | Anubis RPC | `rpc2.anubispace.org`、`rpc.anubispace.org`、`zjgame.web3origin.com/bondrpc` 自动轮换 |
| 24h 成交额、价格历史 | Anubis RPC | 直接读取 RocketSwap V2 主池的 `Swap` / `Sync` 事件 |
| 链级统计、30 天交易、最新交易、持币地址 | Blockscout API | `https://browser.anubispace.org/api/v2`，即 AnubisScan 同链浏览器 API |
| RocketSwap TVL | DeFiLlama | `https://api.llama.fi/protocol/rocketswap-anubis` |
| 公链排名指标 | DeFiLlama | `https://api.llama.fi/v2/chains`、`/protocols`、`/overview/dexs/{chain}`、`/overview/fees/{chain}`；稳定币为 `https://stablecoins.llama.fi/stablecoinchains` |

关于 AnubisScan：它的网页前端参考了 Anubis 链的展示口径，但 `https://anubisscan.io/api/v2/...` 不对外提供公开 API，因此本工具使用同链 Blockscout API 获取浏览器统计，同时所有价格、流动性、成交量都直接用 RPC 从链上储备与事件计算，不依赖浏览器缓存。页面中的区块、交易、地址、代币链接均指向 AnubisScan。

## 计算口径

### 主池选择

每个代币只跟踪一个**流动性最深的 RocketSwap V2 稳定币主池**（DAI 或 USDT 直连池）。当前配置：

| 代币 | 代币合约 | 主池 | 报价资产 |
| --- | --- | --- | --- |
| LGNS | `0x4D1D808a081FdAc440703b3765FC61f8028C06B8` | `0x32a4586797e3f561f41c0f47ca57ed08d64f3dc0` | DAI |
| AiLGNS | `0x256EdB652db43E721EC6A12B6b51b6967D3bb8cB` | `0x0a1cce65d995c6c5100e6f5ba3c388ef34cecaf0` | DAI |
| gLGNS | `0xf140a92C156e76F5A1d3D6f96284b250330F8F4c` | `0x8c4ea5dac01e2e8fb67f50201aa2e10a6949c58d` | DAI |
| fLGNS | `0xffFfBe730E2CdE54D8928D36F547e41DEb66Aaaa` | `0xb4d6674f47a93b17588908aa2e7c6cb3dceb046a` | DAI |
| GD | `0x21b6B0b3FaB224921d3054d187E324a673411B4c` | `0x5c4e917a8877a752bdf54b81a6cbd2c6e61da2aa` | USDT |
| RM | `0x2e045E1380f5F5b6E7550328910A7377c9FcE59D` | `0x8cbabf4e076baaad295fd32b3249e7f9d812b9c5` | USDT |

GD 和 RM 的 DAI 池非常浅，因此使用流动性深得多的 USDT 主池；其余代币使用 DAI 主池。若某代币的主池迁移，修改 `config/app.json` 中对应 `pool.address` 与 `pool.quote` 即可。

### 公式

设某时刻主池储备为：

- 代币储备 `T`（按链上 `decimals()` 换算）
- 稳定币储备 `Q`（按链上 `decimals()` 换算）
- 稳定币兑美元价格 `Pq`（DAI 取 AnubisScan 统计的 `coin_price`，USDT 取浏览器 `exchange_rate`）

则：

- **价格**：`price = Q × Pq / T`
- **流动性**：`liquidity = 2 × Q × Pq`（稳定币侧储备的两倍）
- **24h 成交额**：24 小时内主池全部 `Swap` 事件中，报价资产侧 `amountIn + amountOut` 之和 × `Pq`
- **24h 涨跌 / 最高 / 最低**：由主池 `Sync` 事件得到的 5 分钟收盘价序列计算
- **FDV**：`price × 链上 totalSupply()`
- **主池储备**：直接调用交易对合约的 `getReserves()`

> 说明：24h 成交额统计的是**所选主池**，不是代币在全链所有 DEX / 所有交易对的成交量；它更接近“主力池口径”。价格同样是主池瞬时储备比，低流动性或强控盘池可能出现大幅偏差。
>
> 代币的名称、符号与总量以链上实际值为准。部分代币的单枚价格与 FDV 数值非常大（如 AiLGNS、gLGNS），这是其主池储备与总供应量共同决定的链上结果；页面不使用“全网市值”概念进行平滑或修正。

### 链级指标

- TPS：最近 20 个区块的交易总数 ÷ 这些区块的时间跨度
- Gas 利用率：最新区块 `gasUsed / gasLimit`
- 网络利用率：AnubisScan 统计口径
- RocketSwap TVL：DeFiLlama 的 RocketSwap Anubis（V2 + V3 父协议）TVL

## 配置

所有配置在 [config/app.json](config/app.json)。

关键字段：

```jsonc
{
  "chain": {
    "id": 6714,
    "rpcUrls": ["..."],            // 可自动故障切换
    "blockscoutApi": "https://browser.anubispace.org/api/v2"
  },
  "poll": {
    "fastMs": 10000,               // 价格、区块、增量日志
    "slowMs": 20000,               // 链级统计、最新交易
    "metaMs": 300000,              // 持币地址等元数据
    "tvlMs": 300000,
    "cacheMs": 60000,
    "resumeMaxAgeMs": 21600000     // 缓存 6 小时内可增量续接
  },
  "quotes": { "DAI": {...}, "USDT": {...} },
  "tokens": [
    {
      "id": "LGNS",
      "symbol": "LGNS",
      "name": "Longinus",
      "address": "0x...",
      "decimals": 9,
      "color": "#F3C15B",
      "pool": { "address": "0x...", "quote": "DAI" }
    }
  ]
}
```

### 更换 / 新增代币主池

1. 修改 `tokens[].pool.address` 和 `tokens[].pool.quote`。
2. 运行：

```bash
npm run scan-pools
```

脚本会检查每个配置代币在 RocketSwap V2 的 DAI / USDT 直连池，并按流动性从高到低输出含当前主池标记的候选列表。也可以单独检查一个地址：

```bash
node scripts/find-pools.mjs --token 0xTokenAddress --symbol NEW --decimals 18
```

3. 重启服务。配置中的代币地址、主池地址、报价资产会参与缓存签名；一旦变更，旧缓存自动失效并重新回填 24h 历史。

> 当前脚本只检查 DAI / USDT 直连池，不会扫描以其他代币计价的池子或 V3 池。

## 运行与维护

### 目录

```text
anubis-live/
├─ config/app.json          代币、池子、RPC 与轮询配置
├─ server/
│  ├─ index.js              HTTP、SSE、静态文件
│  ├─ collector.js          采集、回填、计算、缓存
│  ├─ rpc.js                JSON-RPC 故障切换 / 批量
│  ├─ explorer.js           Blockscout / DeFiLlama 客户端
│  ├─ rankings.js           DeFiLlama 公链排名采集、缓存与排序
│  ├─ metrics.js            ABI 解码与纯计算函数
│  └─ store.js              原子读写缓存
├─ public/
│  ├─ index.html / app.js / styles.css      桌面版
│  ├─ mobile.html / mobile.js / mobile.css  手机版
│  ├─ theme-init.js / theme.js               主题解析与切换
│  ├─ theme-light.css                        亮色主题覆盖
│  ├─ theme-tech.css                         科技主题（Command Deck，默认）
│  ├─ rankings.css / rankings-ui.js          公链排名样式与交互（桌面 / 手机共用）
│  ├─ static-shim.js / static-mode.css       GitHub Pages 静态导出专用路由与提示
│  ├─ format.js             桌面与手机共用的数字格式化
│  └─ favicon.svg
├─ scripts/
│  ├─ find-pools.mjs        主池发现辅助
│  ├─ update-rankings.mjs   手动刷新公链排名缓存
│  ├─ build-pages.mjs       生成 GitHub Pages 静态包（dist/）
│  ├─ start-public.ps1      启动本地服务与公网隧道
│  └─ stop-public.ps1       停止 start-public 启动的服务与隧道
├─ .github/workflows/pages.yml               定时/推送/手动触发 Pages 部署
├─ tools/
│  └─ tunnelmole-client/    可选的公网隧道客户端（已随项目安装）
├─ logs/                    运行时日志、public-url.txt、隧道状态（运行时生成）
├─ test/metrics.test.js     链上计算逻辑单元测试
├─ test/format.test.js      数字格式单元测试
├─ test/rankings.test.js    公链排名排序逻辑单元测试
├─ data/cache.json          自动生成的运行缓存
├─ data/rankings.json       公链排名缓存（可重新生成）
├─ start.cmd                Windows 双击启动（仅本机）
├─ start-lan.cmd            Windows 局域网启动（供手机访问）
├─ start-public.cmd         Windows 双击启动公网手机访问
├─ stop-public.cmd          Windows 停止公网手机访问
└─ README.md
```

### 健康检查

```bash
curl http://127.0.0.1:8787/api/health
```

返回 `status`、预热进度、各数据源健康状态、当前 SSE 客户端数，以及 `rankings` 的缓存时间与刷新状态。

### 清空缓存

停止服务后删除 `data/cache.json`，下次启动会重新回填 24h 主池历史。删除 `data/rankings.json` 后，下次启动或运行 `npm run rankings:update` 会重新采集全部公链排名数据。

### 测试

```bash
npm test
```

当前包含链上计算（储备 / Swap / Sync 解码、价格与历史）、数字格式化与公链排名排序 / 详情字段三组单元测试，共 20 项。

### 接口

| 路径 | 说明 |
| --- | --- |
| `GET /` | 桌面版实时看板（手机 UA 默认跳转 `/mobile`） |
| `GET /mobile` | 手机版实时看板 |
| `GET /?desktop=1` | 强制打开桌面版 |
| `GET /api/snapshot` | 完整状态（含 24h 价格历史与 30 天交易） |
| `GET /api/live` | 实时状态（不含历史数组） |
| `GET /api/rankings` | 公链排名数据（6 个条件的 Anubis 排名、Top 20、相邻名次 / 差距详情与更新时间） |
| `GET /api/health` | 健康状态 |
| `GET /api/stream` | SSE：`snapshot` / `live` / `progress` 事件 |

## 实现说明

- 服务只监听 `127.0.0.1`（除非显式设置 `HOST=0.0.0.0`），无写接口、无登录、无密钥。
- 缓存以“快照 + 每个主池的 1 分钟成交额桶 + 最后扫描区块”保存，且为原子写入。
- 预热阶段会先返回当前价格与池子数据，再按主池逐个补齐历史；每个主池完成后前端即可使用。
- 所有 RPC 请求都有超时与多节点轮换；某个 RPC 失败会自动切换。日志读取按 5,000 个区块分片并发请求，失败时递归拆小范围重试。
- 增量日志先完整拉取再写入成交量桶，避免半途失败导致重复计数。
- 前端无外部脚本、字体或 CDN 依赖；默认 CSP 为 `default-src 'self'`。
- 公链排名数据由服务端定时缓存到文件，浏览器只读取本地 `/api/rankings`，不在浏览器直接请求 DeFiLlama；主题切换全部由本地静态脚本完成。

## 已知边界

- 只跟踪每个代币的一个主池；跨多个 DEX / 交易对的总成交量不在本工具范围内。
- 24h 历史为启动时从 `Sync` 事件重建 + 运行中采样；进程被强杀时未落盘的最近数据最多损失一个缓存周期（约 60 秒），重启后由区块日志补齐。
- 如果主池流动性迁移到其他池，需要更新配置（可用 `npm run scan-pools` 辅助定位）。
- Blockscout API 或 RPC 不可用时页面会保留最后成功数据并在状态栏标记“数据源降级”，恢复后自动更新。
- AnubisScan 网页端风格与统计口径可能变化；链上价格与成交量始终直接来自 RPC。
- 部分免费公网隧道会缓冲或丢弃长期 SSE 响应；公网链接使用 `?poll=1` 轮询模式，或让前端在 SSE 超时后自动降级为每 15 秒刷新。公网轮询模式的实时性略低于本机 SSE，这是隧道兼容性取舍。
- 公链排名仅覆盖 DeFiLlama 有收录的指标与公链，是特定口径下的排名；DeFiLlama 可能调整接口或链名称，必要时运行 `npm run rankings:update` 重新生成缓存。Anubis 不同指标的排名分母不同，不能跨指标直接比较名次。
- GitHub Pages 版是静态快照：页面加载后不会自动轮询；数据随 Actions 构建更新，可能有至少数分钟延迟，且不能替代一直运行的本地 / 自托管实时服务。

## 可选：开机自启

本项目不自动注册系统计划任务。如果希望登录 Windows 后自动启动，可用任务计划程序新建任务：

- 触发器：当前用户登录时
- 操作：启动程序 `node.exe`
- 参数：`server\index.js`
- 起始于：`E:\deepseekfiles\anubis-live`

或者直接使用单位 / 团队常用的进程管理工具（如 pm2、NSSM）守护 `node server/index.js`。如需要，我也可以按你的要求把开机自启任务实际配置好。
