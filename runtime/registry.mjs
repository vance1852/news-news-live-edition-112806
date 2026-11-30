// 受控 ESM 加载的全局实例注册表与挂钩。
// registerHooks 在主线程运行，因此可与运行时共享本模块的 Map，
// 用虚拟 URL 区分“同一插件文件在不同班次/频道里的不同实例”。
import { createRequire } from 'node:module';

const moduleApi = createRequire(import.meta.url)('node:module');
const PLUGIN_SCHEME = 'plugin-instance:';
const WRAPPER_SCHEME = 'plugin-wrapper:';

/** instanceKey -> 实例记录 */
export const instances = new Map();
/** wrapper URL -> 合成包装模块来源（缓存，避免重复构造） */
const wrapperSourceCache = new Map();

export function registerInstance(record) {
  if (instances.has(record.key)) {
    throw new Error(`实例键重复注册: ${record.key}`);
  }
  instances.set(record.key, record);
  return record;
}

export function getInstance(key) {
  const rec = instances.get(key);
  if (!rec) {
    throw new Error(`未登记的插件实例: ${key}`);
  }
  return rec;
}

export function deleteInstance(key) {
  instances.delete(key);
  // 顺带清理指向该实例的包装缓存
  const marker = `//${encodeURIComponent(key)}?`;
  for (const url of wrapperSourceCache.keys()) {
    if (url.includes(marker)) wrapperSourceCache.delete(url);
  }
}

export function buildPluginUrl(key) {
  return `${PLUGIN_SCHEME}//${encodeURIComponent(key)}`;
}

export function isPluginUrl(url) {
  return url.startsWith(PLUGIN_SCHEME);
}

/**
 * 构造一个“依赖包装模块”的虚拟 URL。
 * 局部名编入 URL：每个 (目标实例, 模式, 局部名) 一个独立包装，
 * 使 value 模式的快照在该使用方图里只求值一次且语义清晰。
 */
export function buildWrapperUrl(targetKey, mode, local) {
  return `${WRAPPER_SCHEME}//${encodeURIComponent(targetKey)}?mode=${mode}&local=${encodeURIComponent(local)}`;
}

export function isWrapperUrl(url) {
  return url.startsWith(WRAPPER_SCHEME);
}

function parsePluginUrl(url) {
  return decodeURIComponent(url.slice(PLUGIN_SCHEME.length + 2));
}


/**
 * 由消费方实例声明解析一个相对/裸模块说明符到目标实例。
 * 依据 manifest 的 imports/readsDuringInit 声明匹配绑定与模式。
 */
function resolveDependency(consumer, specifier) {
  const dep = consumer.imports.find((d) => d.specifier === specifier);
  if (!dep) {
    throw new Error(
      `实例 ${consumer.key} 导入了未在清单声明的说明符 "${specifier}"`
    );
  }
  return dep; // { targetKey, binding, mode, gated }
}

/** value 模式：在包装模块求值时一次性固定当前值 */
function valueWrapperSource(targetUrl, local, targetName, gated, targetKey) {
  const lines = [
    `const __ns = await import(${JSON.stringify(targetUrl)});`,
  ];
  if (gated) {
    lines.push(
      `import { gateCoordinator } from ${JSON.stringify(coordinatorUrl())};`,
      `export const ${local} = gateCoordinator.makeGatedValue(${JSON.stringify(
        targetKey
      )}, ${JSON.stringify(targetName)}, () => __ns.${targetName});`
    );
  } else {
    // 在包装求值这一刻取值并固定，之后不再随实时绑定变化
    lines.push(`export const ${local} = __ns.${targetName};`);
  }
  return lines.join('\n');
}

/** live 模式：透传实时绑定；若为开播后导出则套门禁 */
function liveWrapperSource(targetUrl, local, targetName, gated, targetKey) {
  if (gated) {
    return [
      `const __ns = await import(${JSON.stringify(targetUrl)});`,
      `import { gateCoordinator } from ${JSON.stringify(coordinatorUrl())};`,
      `export const ${local} = gateCoordinator.makeGatedLive(${JSON.stringify(
        targetKey
      )}, ${JSON.stringify(targetName)}, () => __ns.${targetName});`,
    ].join('\n');
  }
  if (local === targetName) {
    // 同名直接再导出，保持 ESM 原生实时绑定语义
    return `export { ${targetName} } from ${JSON.stringify(targetUrl)};`;
  }
  // 别名：用实时 getter 透传，保证读取当下绑定
  return [
    `const __ns = await import(${JSON.stringify(targetUrl)});`,
    `export const ${local} = __ns.${targetName};`,
  ].join('\n');
}

let coordinatorModuleUrl;
export function setCoordinatorUrl(url) {
  coordinatorModuleUrl = url;
}
function coordinatorUrl() {
  if (!coordinatorModuleUrl) {
    throw new Error('门禁协调器 URL 尚未登记');
  }
  return coordinatorModuleUrl;
}

/**
 * 注册主线程 ESM 挂钩。只处理本运行时的虚拟协议，其余说明符交回默认解析。
 */
export function installHooks() {
  const { registerHooks } = moduleApi;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      // 依赖包装 -> 合成模块
      if (isWrapperUrl(specifier)) {
        return { url: specifier, shortCircuit: true };
      }
      // 插件实例虚拟 URL
      if (isPluginUrl(specifier)) {
        return { url: specifier, shortCircuit: true };
      }
      // 门禁协调器自身
      if (specifier === coordinatorModuleUrl) {
        return { url: specifier, shortCircuit: true };
      }
      // 消费方内部的相对/裸说明符：映射到目标实例的包装 URL
      if (context.parentURL && isPluginUrl(context.parentURL)) {
        const consumer = getInstance(parsePluginUrl(context.parentURL));
        const dep = resolveDependency(consumer, specifier);
        const targetUrl = buildPluginUrl(dep.targetKey);
        const wrapperUrl = buildWrapperUrl(dep.targetKey, dep.mode, dep.local);
        if (!wrapperSourceCache.has(wrapperUrl)) {
          const src =
            dep.mode === 'value'
              ? valueWrapperSource(targetUrl, dep.local, dep.targetName, dep.gated, dep.targetKey)
              : liveWrapperSource(targetUrl, dep.local, dep.targetName, dep.gated, dep.targetKey);
          wrapperSourceCache.set(wrapperUrl, src);
        }
        return { url: wrapperUrl, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (isWrapperUrl(url)) {
        const src = wrapperSourceCache.get(url);
        if (!src) {
          throw new Error(`包装模块来源缺失: ${url}`);
        }
        return { format: 'module', source: src, shortCircuit: true };
      }
      if (isPluginUrl(url)) {
        const key = parsePluginUrl(url);
        const rec = getInstance(key);
        return { format: 'module', source: rec.source, shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });
}
