# 直播字幕插件的 JavaScript 热替换与节目接力

fixtures/program.txt 是交接的源文本。fixtures/scenario.json 保存编制条件、目标和演练记录。所有媒体内容、人物编号及播出端均为本地合成资料。

## 资料约定

模块声明中的 readsDuringInit 记录初始化前必须读取的导出，callsAfterReady 记录运行时调用。live 表示读取当前绑定，value 表示在取得时固定的值。staged、displayed、disposed 分别表示收到、实显和明确退出。记录用于本地合成联调。

## 读取资料

使用 Node.js 24.22.2 和 JavaScript ESM，依赖为 Node.js 标准库。在根目录执行 `node --test` 核对和读取交换资料。运行 `node bundle.mjs` 查看源字节数和场景字段，或传入另一份同结构目录。manifest.json 保存源文本及场景文件的 SHA-256。

fixtures/plugins 内是真实的合成 ESM 输入，列表中的 file 相对 fixtures。原生插件测试直接导入文件，只核对样本的绑定变化与原生初始化表现。
