// 装载分析器：在真正 import 之前，依据清单声明判断一组模块能否装载。
//
// 区分四类声明：
//   live   实时绑定（读取当前值，可参与循环，只要初始化期不读取即可共存）
//   value  一次性值（在依赖包装求值时固定，构成初始化期硬先后关系）
//   初始化期读取 readsDuringInit：无论 live/value，都构成“对方必须先完成初始化”的硬边
//   异步等待 awaitInit：等待对方异步初始化完成，同样是硬边，且对方必须存在异步来源
//
// 输出：可装载判定、强连通分量（互相声明但各自可完成的可共存组）、
// 以及带模块 id/rev 与导出位置说明的阻塞原因。

/** Tarjan 强连通分量：找出互相声明的模块组 */
function tarjan(nodes, edges) {
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const comps = [];
  let counter = 0;

  const adj = new Map(nodes.map((n) => [n, []]));
  for (const e of edges) adj.get(e.from).push(e.to);

  function strong(v) {
    index.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v)) {
      if (!index.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), index.get(w)));
      }
    }
    if (low.get(v) === index.get(v)) {
      const comp = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      comps.push(comp);
    }
  }
  for (const n of nodes) if (!index.has(n)) strong(n);
  return comps;
}

function keyOf(mod) {
  return `${mod.id}/${mod.rev}`;
}

/**
 * 分析一次装载。
 * @param {Array} modules 清单中的模块声明（已限定到本 edition 所需集合）
 * @returns {{loadable:boolean, components:Array, hardEdges:Array, blockers:Array, nodes:Array}}
 */
export function analyzeLoadability(modules) {
  const blockers = [];
  const nodeSet = new Map(modules.map((m) => [keyOf(m), m]));
  const nodes = [...nodeSet.keys()];

  const findModule = (id) => modules.find((m) => m.id === id);
  const loc = (mod, binding) =>
    `模块 ${mod.id} 修订 ${mod.rev}（${mod.file}）导出 "${binding}"`;

  // 声明边：value / 初始化期读取 / 异步等待为硬边；纯 live 运行时引用为软边
  const hardEdges = [];
  const softEdges = [];
  const allEdges = [];

  function resolveBindingRef(fromMod, ref) {
    const [id, binding] = ref.split('.');
    const target = findModule(id);
    if (!target) {
      blockers.push({
        code: 'TARGET_MODULE_MISSING',
        from: keyOf(fromMod),
        ref,
        message: `${keyOf(fromMod)} 引用了集合内不存在的模块 "${id}"（导出 ${binding}）`,
      });
      return null;
    }
    if (!target.exports.includes(binding)) {
      blockers.push({
        code: 'TARGET_EXPORT_MISSING',
        from: keyOf(fromMod),
        ref,
        message: `${keyOf(fromMod)} 需要 ${loc(target, binding)}，但该模块未导出此名称`,
      });
      return null;
    }
    return { target, binding };
  }

  for (const mod of modules) {
    // imports：live/value
    for (const imp of mod.imports || []) {
      const r = resolveBindingRef(mod, imp.binding);
      if (!r) continue;
      const edge = {
        from: keyOf(mod),
        to: keyOf(r.target),
        binding: imp.binding,
        mode: imp.mode,
        reason: `imports ${imp.binding} (${imp.mode})`,
      };
      allEdges.push(edge);
      if (imp.mode === 'value') hardEdges.push(edge);
      else softEdges.push(edge);
    }
    // 初始化期读取：硬先后关系
    for (const ref of mod.readsDuringInit || []) {
      const r = resolveBindingRef(mod, ref);
      if (!r) continue;
      hardEdges.push({
        from: keyOf(mod),
        to: keyOf(r.target),
        binding: ref,
        mode: 'init-read',
        reason: `readsDuringInit ${ref}`,
      });
    }
    // 显式等待对方异步初始化
    for (const ref of mod.awaitsInit || []) {
      const r = resolveBindingRef(mod, ref);
      if (!r) continue;
      if (!r.target.asyncInit) {
        blockers.push({
          code: 'INIT_SOURCE_ABSENT',
          from: keyOf(mod),
          ref,
          message:
            `${keyOf(mod)} 等待 ${ref} 的异步初始化，但 ${loc(
              r.target,
              r.binding
            )} 没有可完成的异步初始化来源（缺少 asyncInit 声明）`,
        });
      }
      hardEdges.push({
        from: keyOf(mod),
        to: keyOf(r.target),
        binding: ref,
        mode: 'await-init',
        reason: `awaitsInit ${ref}`,
      });
    }
  }

  // 强连通分量：互相声明的模块是否可共存
  const components = tarjan(nodes, allEdges);
  const cyclicComponents = components.filter((c) => c.length > 1);

  // 硬边成环 => 无法确定初始化顺序（取对方尚未初始化的值 / 等待没有完成来源的初始化）
  const hardAdj = new Map(nodes.map((n) => [n, new Set()]));
  for (const e of hardEdges) hardAdj.get(e.from)?.add(e.to);
  for (const comp of cyclicComponents) {
    const inComp = new Set(comp);
    const cyclicHard = hardEdges.filter(
      (e) => inComp.has(e.from) && inComp.has(e.to)
    );
    if (cyclicHard.length > 0) {
      blockers.push({
        code: 'INIT_ORDER_CYCLE',
        component: comp.sort(),
        edges: cyclicHard.map((e) => `${e.from} -> ${e.to} [${e.reason}]`),
        message:
          `模块组 ${comp.sort().join(', ')} 在初始化期互相前置，无法装载：\n` +
          cyclicHard
            .map(
              (e) =>
                `  ${e.from} 经 ${e.reason} 要求 ${e.to} 先完成（涉及导出 ${e.binding}）`
            )
            .join('\n'),
      });
    }
  }

  // 直播绑定成环但无硬边 => 可共存（各自可完成初始化，运行时再读当前绑定）
  const coexistent = cyclicComponents
    .filter((comp) => {
      const inComp = new Set(comp);
      return !hardEdges.some(
        (e) => inComp.has(e.from) && inComp.has(e.to)
      );
    })
    .map((c) => c.sort());

  // 硬边拓扑序（无环时给出建议装载顺序）
  let initOrder = null;
  if (!blockers.some((b) => b.code === 'INIT_ORDER_CYCLE')) {
    initOrder = topoSort(nodes, hardEdges);
  }

  return {
    loadable: blockers.length === 0,
    blockers,
    nodes,
    hardEdges: hardEdges.map((e) => `${e.from} -> ${e.to} [${e.reason}]`),
    softEdges: softEdges.map((e) => `${e.from} -> ${e.to} [${e.reason}]`),
    coexistentGroups: coexistent,
    cyclicComponents: cyclicComponents.map((c) => c.sort()),
    initOrder,
  };
}

function topoSort(nodes, edges) {
  const indeg = new Map(nodes.map((n) => [n, 0]));
  const adj = new Map(nodes.map((n) => [n, []]));
  for (const e of edges) {
    adj.get(e.to).push(e.from);
    indeg.set(e.from, (indeg.get(e.from) || 0) + 1);
  }
  const queue = nodes.filter((n) => indeg.get(n) === 0).sort();
  const order = [];
  while (queue.length) {
    const n = queue.shift();
    order.push(n);
    for (const m of adj.get(n)) {
      indeg.set(m, indeg.get(m) - 1);
      if (indeg.get(m) === 0) queue.push(m);
    }
    queue.sort();
  }
  return order;
}

/**
 * 判断一个共享公共模块实例能否同时满足所有使用方的生命期要求。
 * @param {object} sharedInstance 候选复用实例记录
 * @param {Array} consumers  使用方实例记录（含 edition/channel 生命期）
 */
export function assessSharing(sharedInstance, consumers) {
  const reasons = [];
  let reusable = true;

  if (sharedInstance.sharing !== 'permitted') {
    reusable = false;
    reasons.push(
      `实例 ${sharedInstance.key} 未声明 sharing=permitted，不允许跨班次/频道复用`
    );
  }
  // 私有字典同名也不得共享：私有作用域不同即拒绝
  const scopes = new Set(consumers.map((c) => c.privateScope).filter(Boolean));
  if (sharedInstance.privateScope && scopes.size > 0) {
    reusable = false;
    reasons.push(
      `实例 ${sharedInstance.key} 是栏目私有的（作用域 ${sharedInstance.privateScope}），不能与其他班次共享同名字典`
    );
  }
  // 生命期：任一使用方要求的在岗时长超出共享实例承诺即不可复用
  const requiredAirings = new Set(
    consumers.flatMap((c) => c.requiredLifetimes || [])
  );
  const supported = new Set(sharedInstance.supportedLifetimes || []);
  for (const req of requiredAirings) {
    if (!supported.has(req)) {
      reusable = false;
      reasons.push(
        `复用 ${sharedInstance.key} 无法兑现使用方的生命期要求 "${req}"：该实例仅承诺 ${[...supported].join(', ') || '（未声明）'}`
      );
    }
  }
  return {
    reusable,
    instance: sharedInstance.key,
    consumers: consumers.map((c) => c.key),
    reasons,
  };
}
