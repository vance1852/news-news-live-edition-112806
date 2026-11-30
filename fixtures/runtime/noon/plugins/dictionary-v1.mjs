// 公共字典：声明允许共享（sharing=permitted），含可被复用的生命期承诺。
export let shared = '连线准备中';

export function update(text) {
  shared = text;
}

// 开播后才可调用的导出（由清单登记为 gated）
export function broadcast(text) {
  shared = '播出:' + text;
  return shared;
}

export async function dispose() {
  shared = '已回收';
}
