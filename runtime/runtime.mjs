// 受控 ESM 运行时：装载 edition、按频道切换运行实例、跟踪字幕回执并在退场时回收。
import { readFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import {
  installHooks,
  registerInstance,
  getInstance,
  deleteInstance,
  buildPluginUrl,
  setCoordinatorUrl,
} from './registry.mjs';
import { gateCoordinator } from './coordinator.mjs';
import { analyzeLoadability, assessSharing } from './analyzer.mjs';

let hooksInstalled = false;

// 反馈状态：编码完成 / 已实际展示 / 待人工取回
const FEEDBACK = Object.freeze({
  ENCODED: 'encoded',
  DISPLAYED: 'displayed',
  PENDING_PICKUP: 'pending',
});
// 仍在途（尚未拿到终态回执）的状态
const IN_FLIGHT = new Set([FEEDBACK.ENCODED, FEEDBACK.PENDING_PICKUP]);

let runtimeSeq = 0;

export class Runtime {
  constructor() {
    if (!hooksInstalled) {
      setCoordinatorUrl(new URL('./coordinator.mjs', import.meta.url).href);
      installHooks();
      hooksInstalled = true;
    }
    // 每个 Runtime 一个进程内唯一作用域，避免多个运行时在全局注册表中键冲突
    this.scope = `rt${++runtimeSeq}`;
    /** editionId -> Edition */
    this.editions = new Map();
    /** channel -> { editionId, instanceKey, entryExport } */
    this.routing = new Map();
    /** 字幕 id -> 跟踪记录 */
    this.items = new Map();
    /** 已退场可追溯的历史记录（保留追溯，不占活动引用） */
    this.history = [];
    /** 实例键 -> 使用方引用计数（频道 + 在途字幕） */
    this.refs = new Map();
  }

  /** 从节目清单目录装载一套合成插件为一个 edition（候选版） */
  async loadEdition(editionId, manifestDir, opts = {}) {
    if (this.editions.has(editionId)) {
      throw new Error(`edition 已存在: ${editionId}`);
    }
    const dir = isAbsolute(manifestDir) ? manifestDir : join(process.cwd(), manifestDir);
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.runtime.json'), 'utf8'));

    // 1) 静态可装载性分析
    const analysis = analyzeLoadability(manifest.modules);
    if (!analysis.loadable) {
      const err = new Error(
        `edition ${editionId} 装载分析未通过：\n` +
          analysis.blockers.map((b) => b.message).join('\n')
      );
      err.code = 'EDITION_NOT_LOADABLE';
      err.analysis = analysis;
      throw err;
    }

    const edition = new Edition(editionId, dir, manifest, analysis, this);
    this.editions.set(editionId, edition);

    try {
      await edition.instantiate(opts);
    } catch (e) {
      // 候选依赖加载失败：回滚已登记实例，绝不动到在播的其他 edition
      edition.rollback();
      this.editions.delete(editionId);
      throw e;
    }
    return edition;
  }

  /** 场务按频道把运行实例从旧版切到候选版。返回切换实证。 */
  async switchChannel(channel, editionId, entryExport) {
    const edition = this.editions.get(editionId);
    if (!edition) throw new Error(`未装载的 edition: ${editionId}`);
    const target = edition.resolveEntryInstance(channel, entryExport);

    const before = this.routing.get(channel) || null;
    // 先在候选实例上做一次实证调用（由清单提供的探针），通过才改路由
    await edition.probe(target, entryExport);

    // 入口实例的传递依赖闭包：频道对闭包内每个实例（含共享实例）持一份引用，
    // 这样一个频道回退只释放自己的份额，不会结束另一频道仍在用的共享实例。
    const newClosure = edition.closureOf(target.key);
    const oldClosure = before
      ? this.editions.get(before.editionId).closureOf(before.instanceKey)
      : [];

    const after = { editionId, instanceKey: target.key, entryExport };
    this.routing.set(channel, after);
    for (const k of newClosure) this.addRef(k, { kind: 'channel', channel });
    for (const k of oldClosure) {
      if (!newClosure.includes(k)) this.releaseRef(k, { kind: 'channel', channel });
    }
    return { channel, before, after, closure: newClosure, switchedAt: Date.now() };
  }

  /** 取消某频道的候选切换：保持旧实例当班，频道不受影响 */
  cancelSwitch(channel) {
    const cur = this.routing.get(channel);
    if (!cur) return { channel, cancelled: false };
    return { channel, cancelled: true, remains: cur };
  }

  /**
   * 提交一条字幕事件。
   * 已进入旧版处理且回执未到的字幕仍属旧版；新事件按当前路由实证后的实例处理。
   */
  async submit(channel, itemId, payload) {
    const route = this.routing.get(channel);
    if (!route) throw new Error(`频道 ${channel} 尚无当班实例`);
    const inst = getInstance(route.instanceKey);
    const exportName = route.entryExport.split('.')[1];
    const encoded = await inst.namespace[exportName](payload);

    const record = {
      itemId,
      channel,
      // 实际经过的模块实例、导出版本
      trail: [
        {
          instanceKey: inst.key,
          moduleId: inst.moduleId,
          rev: inst.rev,
          export: route.entryExport,
          at: Date.now(),
        },
      ],
      feedback: FEEDBACK.ENCODED,
      active: true,
    };
    this.items.set(itemId, record);
    this.addRef(inst.key, { kind: 'item', itemId });
    return { itemId, encoded, feedback: record.feedback };
  }

  /** 节目端反馈：encoded(编码完成) / displayed(实显) / pending(待人工取回) */
  feedback(itemId, kind) {
    const record = this.items.get(itemId);
    if (!record) throw new Error(`未知字幕: ${itemId}`);
    const normalized =
      kind === 'displayed'
        ? FEEDBACK.DISPLAYED
        : kind === 'pending'
        ? FEEDBACK.PENDING_PICKUP
        : FEEDBACK.ENCODED;
    record.feedback = normalized;
    // 实显是终态：该字幕不再在途，释放其占用实例
    if (normalized === FEEDBACK.DISPLAYED) {
      const ref = record.trail[record.trail.length - 1];
      this.releaseRef(ref.instanceKey, { kind: 'item', itemId });
      record.active = false;
    }
    return { itemId, feedback: normalized };
  }

  /** 从一条已展示字幕查出实际经过的实例、导出版本和回执 */
  trace(itemId) {
    const record = this.items.get(itemId);
    if (!record) {
      const h = this.history.find((r) => r.itemId === itemId);
      return h || null;
    }
    return {
      itemId: record.itemId,
      channel: record.channel,
      feedback: record.feedback,
      inFlight: IN_FLIGHT.has(record.feedback),
      trail: record.trail,
    };
  }

  addRef(key, ref) {
    if (!this.refs.has(key)) this.refs.set(key, { count: 0, refs: [] });
    const box = this.refs.get(key);
    box.count += 1;
    box.refs.push(ref);
  }

  releaseRef(key, ref) {
    const box = this.refs.get(key);
    if (!box) return;
    const idx = box.refs.findIndex((r) => {
      if (r.kind !== ref.kind) return false;
      return ref.kind === 'channel' ? r.channel === ref.channel : r.itemId === ref.itemId;
    });
    if (idx >= 0) {
      box.refs.splice(idx, 1);
      box.count -= 1;
    }
    if (box.count === 0) this.reclaim(key);
  }

  /** 退场回收：仅以实际送达和仍在途的使用方为准 */
  async reclaim(key) {
    const box = this.refs.get(key);
    if (box && box.count > 0) return; // 仍有使用方，不回收
    const record = this.findInstanceRecord(key);
    if (!record || record.disposed) return;
    // 调用插件声明的 dispose（如有）
    if (record.namespace && typeof record.namespace.dispose === 'function') {
      await record.namespace.dispose();
    }
    gateCoordinator.unregister(key);
    deleteInstance(key);
    this.refs.delete(key);
    record.disposed = true;
    this.history.push({ instanceKey: key, reclaimedAt: Date.now() });
  }

  findInstanceRecord(key) {
    for (const ed of this.editions.values()) {
      if (ed.instances.has(key)) return ed.instances.get(key);
    }
    return null;
  }

  /** 结束整个 edition：只回收已无实际送达/在途使用方的实例 */
  async retireEdition(editionId) {
    const edition = this.editions.get(editionId);
    if (!edition) throw new Error(`未装载的 edition: ${editionId}`);
    const reclaimed = [];
    for (const key of [...edition.instances.keys()]) {
      const box = this.refs.get(key);
      if (!box || box.count === 0) {
        await this.reclaim(key);
        reclaimed.push(key);
      }
      // 仍被频道或在途字幕引用的实例保留，等回执后由 releaseRef 触发回收
    }
    return { editionId, reclaimed, retained: [...edition.instances.keys()].filter((k) => {
      const r = edition.instances.get(k);
      return !r.disposed;
    }) };
  }

  status() {
    return {
      editions: [...this.editions.keys()],
      routing: Object.fromEntries(this.routing),
      activeItems: [...this.items.values()].filter((r) => r.active).map((r) => ({
        itemId: r.itemId, channel: r.channel, feedback: r.feedback,
      })),
      refs: Object.fromEntries([...this.refs].map(([k, v]) => [k, v.count])),
    };
  }
}

class Edition {
  constructor(editionId, dir, manifest, analysis, runtime) {
    this.editionId = editionId;
    this.dir = dir;
    this.manifest = manifest;
    this.analysis = analysis;
    this.runtime = runtime;
    /** instanceKey -> 实例记录 */
    this.instances = new Map();
  }

  instanceKey(mod) {
    return `${mod.id}/${mod.rev}@${this.runtime.scope}/${this.editionId}`;
  }

  /** 私有作用域：同名字典在不同班次/频道永不共享 */
  privateScopeFor(mod) {
    if (mod.sharing === 'private') {
      return `${this.editionId}:${mod.privateChannel || '*'}`;
    }
    return null;
  }

  async instantiate() {
    const { initOrder } = this.analysis;
    // 阶段一：先登记全部实例记录（含依赖映射），使循环 live 引用在 ESM
    // 回溯加载任一模块时，注册表都能解析到目标实例而不缺失。
    for (const key of initOrder) {
      const mod = this.manifest.modules.find((m) => `${m.id}/${m.rev}` === key);
      await this.registerOne(mod);
    }
    // 阶段二：按硬边拓扑序逐个 ESM 求值；纯 live 环由实时绑定自然支持。
    for (const key of initOrder) {
      const mod = this.manifest.modules.find((m) => `${m.id}/${m.rev}` === key);
      const rec = this.instances.get(this.instanceKey(mod));
      rec.namespace = await import(buildPluginUrl(rec.key));
    }
    // 阶段三：异步初始化按拓扑序 await，保证等待方有完成来源
    for (const key of initOrder) {
      const mod = this.manifest.modules.find((m) => `${m.id}/${m.rev}` === key);
      const rec = this.instances.get(this.instanceKey(mod));
      if (rec.asyncInit) {
        gateCoordinator.beginInit(rec.key);
        try {
          await rec.namespace[rec.asyncInitExport]();
          gateCoordinator.markInitDone(rec.key);
        } catch (e) {
          gateCoordinator.markInitFailed(rec.key, e);
          throw e;
        }
      } else {
        // 无异步来源的实例也登记已完成信号，使等待方能区分“无来源”与“未完成”
        gateCoordinator.beginInit(rec.key);
        gateCoordinator.markInitDone(rec.key);
      }
    }
    // 全部就绪后开播，门禁导出方可调用
    for (const rec of this.instances.values()) {
      gateCoordinator.setOnAir(rec.key, true);
    }
  }

  keyOf(mod) {
    return `${mod.id}/${mod.rev}`;
  }

  async registerOne(mod) {
    const key = this.instanceKey(mod);
    const source = await readFile(join(this.dir, mod.file), 'utf8');

    // 依赖解析到具体目标实例键
    const imports = (mod.imports || []).map((imp) => {
      const [id, exportName] = imp.binding.split('.');
      const target = this.manifest.modules.find((m) => m.id === id);
      const gated = (target.gatedExports || []).includes(exportName);
      const specifier = this.specifierFor(mod, imp);
      const local = this.localNameFor(mod, imp, exportName);
      return {
        specifier,
        binding: imp.binding,
        local,
        targetName: exportName,
        mode: imp.mode,
        targetKey: this.instanceKey(target),
        gated,
      };
    });

    const record = {
      key,
      moduleId: mod.id,
      rev: mod.rev,
      file: mod.file,
      source,
      imports,
      namespace: null,
      sharing: mod.sharing || 'private',
      privateScope: this.privateScopeFor(mod),
      supportedLifetimes: mod.supportedLifetimes || [],
      gatedExports: mod.gatedExports || [],
      asyncInit: Boolean(mod.asyncInit),
      asyncInitExport: mod.asyncInit || null,
      disposed: false,
    };
    gateCoordinator.register(key, { gatedBindings: record.gatedExports });
    registerInstance(record);
    this.instances.set(key, record);
    return record;
  }

  /** 把清单绑定映射回插件源码里实际写的说明符（相对路径） */
  specifierFor(mod, imp) {
    const declared = (mod.importSpecifiers || []).find((s) => s.binding === imp.binding && s.mode === imp.mode);
    if (declared) return declared.specifier;
    // 回退：按目标文件名推断
    const [id] = imp.binding.split('.');
    const target = this.manifest.modules.find((m) => m.id === id);
    return `./${target.file.split('/').pop()}`;
  }

  /**
   * 包装模块对外导出的名 = 插件 import 语句里花括号中的原始导出名。
   * 别名（as xxx）只存在于插件局部作用域，包装层不感知。
   */
  localNameFor(mod, imp, exportName) {
    return exportName;
  }

  resolveEntryInstance(channel, entryExport) {
    const [id] = entryExport.split('.');
    for (const rec of this.instances.values()) {
      if (rec.moduleId === id) return rec;
    }
    throw new Error(`edition ${this.editionId} 中找不到频道 ${channel} 需要的导出 ${entryExport}`);
  }

  /** 入口实例的传递依赖闭包（含自身），用于频道级引用计数 */
  closureOf(entryKey) {
    const seen = new Set();
    const walk = (k) => {
      if (seen.has(k)) return;
      seen.add(k);
      const rec = this.instances.get(k);
      if (!rec) return;
      for (const dep of rec.imports) walk(dep.targetKey);
    };
    walk(entryKey);
    return [...seen];
  }

  async probe(record, entryExport) {
    const binding = entryExport.split('.')[1];
    const fn = record.namespace[binding];
    if (typeof fn !== 'function') {
      throw new Error(`切换实证失败：${record.key}#${binding} 不可调用`);
    }
    // 探针使用清单声明的样本输入；不产生频道路由副作用
    const sample = this.manifest.probe?.[entryExport];
    if (sample !== undefined) await fn(sample);
    return true;
  }

  rollback() {
    for (const rec of this.instances.values()) {
      if (!rec.disposed) {
        gateCoordinator.unregister(rec.key);
        deleteInstance(rec.key);
        rec.disposed = true;
      }
    }
    this.instances.clear();
  }
}

export { FEEDBACK, assessSharing };
