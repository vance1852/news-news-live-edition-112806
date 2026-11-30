// 端到端演示：场务用同一运行时导入下一套插件、运行频道、切换、取消、反馈、追溯、退场。
// 运行：node demo.mjs
import { Runtime } from './runtime/runtime.mjs';

const rt = new Runtime();

// 1) 导入候选版（先做可装载分析，再受控 ESM 装载）
const noon = await rt.loadEdition('noon', 'fixtures/runtime/noon');
const night = await rt.loadEdition('night', 'fixtures/runtime/night');
console.log('装载顺序(noon):', noon.analysis.initOrder);
console.log('可共存的 live 互引组:', noon.analysis.coexistentGroups);

// 2) 按频道切换正在运行的实例（先实证后改路由）
await rt.switchChannel('A', 'noon', 'caption.caption');
await rt.switchChannel('B', 'noon', 'line.caption');

// 3) 提交字幕：旧版在途
await rt.submit('A', 'c-old', '午间稿');
// 4) 切换 A 到夜班；旧字幕仍属旧版，新事件走新版
await rt.switchChannel('A', 'night', 'normalize.caption');
await rt.submit('A', 'c-new', '夜间稿');
console.log('旧字幕轨迹:', rt.trace('c-old').trail[0].instanceKey, '| 在途=', rt.trace('c-old').inFlight);
console.log('新字幕轨迹:', rt.trace('c-new').trail[0].instanceKey);

// 5) 节目端反馈三态
rt.feedback('c-old', 'displayed');
console.log('c-old 回执:', rt.trace('c-old').feedback, '| 在途=', rt.trace('c-old').inFlight);

// 6) 追溯一条已展示字幕实际经过的实例/版本/回执
console.log('追溯 c-new:', JSON.stringify(rt.trace('c-new'), null, 2));

// 7) 退场：只回收无实际送达/在途使用方的实例
const retire = await rt.retireEdition('noon');
console.log('noon 退场回收:', retire.reclaimed, '\n保留(仍在途/在班):', retire.retained);
console.log('当前状态:', JSON.stringify(rt.status(), null, 2));
