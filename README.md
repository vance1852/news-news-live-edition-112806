# 直播字幕插件的 JavaScript 热替换与节目接力

fixtures/program.txt 是交接的源文本。fixtures/scenario.json 保存编制条件、目标和演练记录。所有媒体内容、人物编号及播出端均为本地合成资料。

## 资料约定

模块声明中的 readsDuringInit 记录初始化前必须读取的导出，callsAfterReady 记录运行时调用。live 表示读取当前绑定，value 表示在取得时固定的值。staged、displayed、disposed 分别表示收到、实显和明确退出。记录用于本地合成联调。

## 读取资料

使用 Node.js 24.22.2 和 JavaScript ESM，依赖为 Node.js 标准库。在根目录执行 `node --test` 核对和读取交换资料。运行 `node bundle.mjs` 查看源字节数和场景字段，或传入另一份同结构目录。manifest.json 保存源文本及场景文件的 SHA-256。

fixtures/plugins 内是真实的合成 ESM 输入，列表中的 file 相对 fixtures。原生插件测试直接导入文件，只核对样本的绑定变化与原生初始化表现。

## 受控 ESM 加载与切换运行时（runtime/）

在原生 ESM 之上加一层受控加载，解决两个新版插件同班次互等初始化、以及直播切库时旧字幕读到新库词条的问题。仅加载本地可信合成模块，依赖只有 Node.js 标准库。

- `runtime/registry.mjs`：用 `module.registerHooks`（主线程挂钩）拦截虚拟协议 `plugin-instance:` / `plugin-wrapper:`，按“实例键”区分同一插件文件在不同班次/频道的不同实例；为每个跨模块依赖合成包装模块。
- `runtime/coordinator.mjs`：开播门禁（gated 导出只在开播后可调用）与异步初始化完成信号。
- `runtime/analyzer.mjs`：装载前静态分析可装载范围，给出强连通分量、初始化拓扑序与带模块/导出位置的阻塞原因；并评估公共模块能否被多使用方复用。
- `runtime/runtime.mjs`：`Runtime` / `Edition`，负责装载、按频道实证切换、字幕回执跟踪、引用计数与退场回收。
- `runtime/cli.mjs`：场务统一入口。

### 四类声明

清单（`manifest.runtime.json`）在每个模块上区分：

| 声明 | 含义 | 依赖边性质 |
| --- | --- | --- |
| `imports[].mode = "live"` | 实时绑定，读取当前值 | 软边，可参与循环（初始化期不读即可共存） |
| `imports[].mode = "value"` | 一次性值，在依赖包装求值时固定 | 硬边，要求对方先完成初始化 |
| `readsDuringInit` | 初始化前必须读取的导出 | 硬边（先读取→对方先初始化） |
| `awaitsInit` | 等待对方异步初始化完成 | 硬边，且对方必须有 `asyncInit` 来源 |
| `gatedExports` | 只在开播后可调用的导出 | 经包装层门禁，关闸即抛 `GATED_BEFORE_AIR` |

判定规则：

- 互相 **live** 声明、各自初始化期不读取对方 → 判为可共存组（`coexistentGroups`），由 ESM 实时绑定自然支持。
- 初始化期取对方尚未初始化的一次性值、或等待没有完成来源的异步初始化 → 不可装载，错误带模块 id/rev、文件与导出名位置（`INIT_ORDER_CYCLE` / `INIT_SOURCE_ABSENT` / `TARGET_*_MISSING`）。
- 同名栏目私字典（`sharing: "private"`）按班次/频道作用域各持实例，互不共享；公共模块（`sharing: "permitted"`）复用时用 `assessSharing` 核对同一实例能否兑现所有使用方的生命期要求。

### 切换、回执与回收

- 候选版先 `loadEdition`（分析 + 受控装载），场务再 `switchChannel`：先在候选实例上做探针实证，通过才改路由。
- 已进入旧版处理、回执未到的字幕仍记在旧实例上；新事件按切换实证后的路由处理。`trace(itemId)` 给出字幕实际经过的模块实例、导出版本与回执轨迹。
- 反馈三态：`encoded`（完成编码）、`displayed`（已实际展示，终态）、`pending`（待人工取回，仍在途）。
- 频道对入口实例的**传递依赖闭包**持引用；一个频道回退只释放自己那份，不会结束另一频道在用的共享实例。退场 `retireEdition` 仅回收已无实际送达/在途使用方的实例，在途者等回执后再回收。

### 用法

```bash
node --test                         # 全部测试（含 18 项运行时测试）
node demo.mjs                       # 端到端演示
node runtime/cli.mjs analyze fixtures/runtime/broken     # 只做装载分析
node runtime/cli.mjs load noon fixtures/runtime/noon     # 装载候选版
```

CLI 子命令：`load / analyze / run / cancel / submit / feedback / trace / status / retire`（单次进程执行；跨命令的完整工作流通过库 API `Runtime` 编排，见 `demo.mjs` 与 `test/runtime.test.mjs`）。运行时夹具位于 `fixtures/runtime/<edition>/`，其中 `broken/` 是不可装载的反例。
