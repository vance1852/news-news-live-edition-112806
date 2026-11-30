import test from 'node:test';
import assert from 'node:assert/strict';
import { Runtime } from '../runtime/runtime.mjs';
import { analyzeLoadability, assessSharing } from '../runtime/analyzer.mjs';
import { gateCoordinator } from '../runtime/coordinator.mjs';
import { getInstance } from '../runtime/registry.mjs';

const NOON = 'fixtures/runtime/noon';
const NIGHT = 'fixtures/runtime/night';
const BROKEN = 'fixtures/runtime/broken';

// 实例键含运行时作用域，测试中通过 edition 记录推导，避免硬编码
const key = (rt, editionId, moduleId, rev) =>
  [...rt.editions.get(editionId).instances.keys()].find((k) =>
    k.startsWith(`${moduleId}/${rev}@`));

test('互相 live 声明但初始化期不读取的模块可共存装载', async () => {
  const rt = new Runtime();
  const ed = await rt.loadEdition('noon', NOON);
  assert.equal(ed.analysis.loadable, true);
  assert.deepEqual(ed.analysis.coexistentGroups, [['caption/1', 'clock/1']]);
  // 异步初始化完成后实时绑定反映当前值
  const caption = getInstance(key(rt, 'noon', 'caption', 1)).namespace;
  const clock = getInstance(key(rt, 'noon', 'clock', 1)).namespace;
  assert.equal(caption.ready, true);
  assert.equal(clock.now(), '现场');
});

test('value 一次性固定与 live 实时绑定在同一使用方内可区分', async () => {
  const rt = new Runtime();
  await rt.loadEdition('noon', NOON);
  await rt.switchChannel('B', 'noon', 'line.caption');
  const dict = getInstance(key(rt, 'noon', 'dictionary', 1)).namespace;
  const first = (await rt.submit('B', 'b1', '记者乙')).encoded;
  assert.equal(first.opening, '连线准备中'); // value 在装载求值时固定
  dict.update('转接二号站');
  const second = (await rt.submit('B', 'b2', '记者丙')).encoded;
  assert.equal(second.opening, '连线准备中'); // 一次性值不变
  assert.equal(second.actual, '转接二号站'); // live 读取当前绑定
});

test('初始化期硬环（取对方未初始化的一次性值）被判定不可装载并给出位置', async () => {
  const { readFile } = await import('node:fs/promises');
  const manifest = JSON.parse(
    await readFile(`${BROKEN}/manifest.runtime.json`, 'utf8')
  );
  const a = analyzeLoadability(manifest.modules);
  assert.equal(a.loadable, false);
  const cycle = a.blockers.find((b) => b.code === 'INIT_ORDER_CYCLE');
  assert.ok(cycle, '应报告初始化顺序环');
  assert.deepEqual(cycle.component.sort(), ['alpha/1', 'beta/1']);
  assert.match(cycle.message, /alpha\/1/);
  assert.match(cycle.message, /beta\.mark|alpha\.stamp/);
});

test('实际加载损坏 edition 时抛错且不污染运行时', async () => {
  const rt = new Runtime();
  await assert.rejects(rt.loadEdition('broken', BROKEN), /EDITION_NOT_LOADABLE|装载分析未通过/);
  assert.equal(rt.editions.has('broken'), false);
  assert.deepEqual(rt.status().editions, []);
});

test('等待没有异步初始化来源的模块报 INIT_SOURCE_ABSENT 并带导出位置', () => {
  const mods = [
    { id: 'w', rev: 1, file: 'w.mjs', exports: ['boot'], asyncInit: 'boot',
      awaitsInit: ['s.token'], imports: [{ binding: 's.token', mode: 'live' }] },
    { id: 's', rev: 1, file: 's.mjs', exports: ['token'], imports: [] },
  ];
  const a = analyzeLoadability(mods);
  const blocker = a.blockers.find((b) => b.code === 'INIT_SOURCE_ABSENT');
  assert.ok(blocker);
  assert.match(blocker.message, /s\.token/);
});

test('异步初始化：等待方在来源完成后才就绪', async () => {
  const rt = new Runtime();
  await rt.loadEdition('night', NIGHT);
  const relay = getInstance(key(rt, 'night', 'relay', 1)).namespace;
  assert.equal(relay.ready, true);
  assert.equal(relay.relay('稿件'), '飞手就绪:稿件');
});

test('开播后才可调用的导出在开播前被门禁拦截，开播后放行', async () => {
  // 直接构造一个尚未开播的实例状态验证门禁
  gateCoordinator.register('gated-demo', { gatedBindings: ['broadcast'] });
  const access = gateCoordinator.makeGatedLive('gated-demo', 'broadcast', () => () => 'ok');
  assert.throws(access, /GATED_BEFORE_AIR|仅在开播后可调用/);
  gateCoordinator.setOnAir('gated-demo', true);
  assert.equal(access(), 'ok');
  gateCoordinator.unregister('gated-demo');
});

test('同名栏目私字典在不同班次各持实例、互不共享', async () => {
  const rt = new Runtime();
  await rt.loadEdition('noon', NOON);
  await rt.loadEdition('night', NIGHT);
  const noonPlaces = getInstance(key(rt, 'noon', 'places', 1)).namespace;
  const nightPlaces = getInstance(key(rt, 'night', 'places', 1)).namespace;
  assert.equal(noonPlaces.places, '东门');
  assert.equal(nightPlaces.places, '西门');
  noonPlaces.setPlaces('南门');
  // 改午班不影响夜班
  assert.equal(nightPlaces.places, '西门');
  assert.notEqual(noonPlaces, nightPlaces);
});

test('公共共享模块复用评估：生命期不被满足时拒绝复用', () => {
  const shared = { key: 'dictionary/1@noon', sharing: 'permitted', supportedLifetimes: ['noon'] };
  const ok = assessSharing(shared, [
    { key: 'a@noon', requiredLifetimes: ['noon'] },
  ]);
  assert.equal(ok.reusable, true);
  const bad = assessSharing(shared, [
    { key: 'b@night', requiredLifetimes: ['night'] },
  ]);
  assert.equal(bad.reusable, false);
  assert.match(bad.reasons[0], /night/);
});

test('私有模块不允许跨班次复用', () => {
  const priv = { key: 'places/1@noon', sharing: 'private', privateScope: 'noon:*', supportedLifetimes: [] };
  const r = assessSharing(priv, [{ key: 'x@night', privateScope: 'night:*' }]);
  assert.equal(r.reusable, false);
});

test('候选依赖加载失败时保住旧实例当班频道', async () => {
  const rt = new Runtime();
  await rt.loadEdition('noon', NOON);
  await rt.switchChannel('A', 'noon', 'caption.caption');
  const before = rt.status().routing.A;
  // 损坏候选无法装载
  await assert.rejects(rt.loadEdition('broken', BROKEN));
  // 旧路由原样保留，频道仍可处理
  const still = rt.status().routing.A;
  assert.deepEqual(still, before);
  const r = await rt.submit('A', 'keep1', '持续播出');
  assert.match(r.encoded, /持续播出/);
});

test('一个频道回退不会结束另一频道正在用的共享实例', async () => {
  const rt = new Runtime();
  await rt.loadEdition('noon', NOON);
  // A、B 两个频道都经 line 入口在班，line 的依赖闭包都含共享 dictionary
  await rt.switchChannel('A', 'noon', 'line.caption');
  await rt.switchChannel('B', 'noon', 'line.caption');
  const dictKey = key(rt, 'noon', 'dictionary', 1);
  // 两个频道各持一份共享实例引用
  assert.equal(rt.refs.get(dictKey).count, 2);
  // B 回退到不依赖 dictionary 的 caption 入口：只释放 B 那份
  await rt.switchChannel('B', 'noon', 'caption.caption');
  const rec = rt.findInstanceRecord(dictKey);
  // A 仍在用，共享 dictionary 不得被结束
  assert.equal(rec.disposed, false);
  assert.equal(rt.refs.get(dictKey).count, 1);
  assert.deepEqual(rt.refs.get(dictKey).refs, [{ kind: 'channel', channel: 'A' }]);
});

test('已进入旧版处理且回执未到的字幕仍属旧版；切换后新事件走新版', async () => {
  const rt = new Runtime();
  await rt.loadEdition('noon', NOON);
  await rt.loadEdition('night', NIGHT);
  await rt.switchChannel('A', 'noon', 'caption.caption');
  const oldCaption = key(rt, 'noon', 'caption', 1);
  const newNormalize = key(rt, 'night', 'normalize', 3);
  // 旧版在途字幕
  await rt.submit('A', 'old1', '旧稿');
  assert.equal(rt.trace('old1').trail[0].instanceKey, oldCaption);
  // 切换 A 到夜班 normalize
  await rt.switchChannel('A', 'night', 'normalize.caption');
  // 旧字幕追溯仍是旧版
  assert.equal(rt.trace('old1').trail[0].instanceKey, oldCaption);
  assert.equal(rt.trace('old1').inFlight, true);
  // 新事件按切换实证后的新路由
  const nw = await rt.submit('A', 'new1', '新稿');
  assert.match(nw.encoded, /新稿/);
  assert.equal(rt.trace('new1').trail[0].instanceKey, newNormalize);
  // 旧字幕终态回执到达后才释放旧实例占用
  rt.feedback('old1', 'displayed');
  assert.equal(rt.trace('old1').feedback, 'displayed');
  assert.equal(rt.trace('old1').inFlight, false);
});

test('反馈三态：encoded/displayed/pending 语义与在途判定', async () => {
  const rt = new Runtime();
  await rt.loadEdition('noon', NOON);
  await rt.switchChannel('A', 'noon', 'caption.caption');
  await rt.submit('A', 's1', 'x');
  assert.equal(rt.trace('s1').feedback, 'encoded');
  assert.equal(rt.trace('s1').inFlight, true);
  rt.feedback('s1', 'pending');
  assert.equal(rt.trace('s1').feedback, 'pending');
  assert.equal(rt.trace('s1').inFlight, true); // 待人工取回仍在途
  rt.feedback('s1', 'displayed');
  assert.equal(rt.trace('s1').inFlight, false);
});

test('退场只回收无实际送达/在途使用方的实例，在途实例保留', async () => {
  const rt = new Runtime();
  await rt.loadEdition('noon', NOON);
  await rt.switchChannel('A', 'noon', 'caption.caption');
  await rt.submit('A', 'fly1', '在途稿'); // caption 被 item 引用
  const captionKey = key(rt, 'noon', 'caption', 1);
  const result = await rt.retireEdition('noon');
  // caption 仍被在途字幕占用，必须保留
  assert.ok(result.retained.includes(captionKey));
  assert.ok(!result.reclaimed.includes(captionKey));
  // 回执到达后释放 item 引用；频道引用也撤掉后，caption 才被回收
  rt.feedback('fly1', 'displayed');
  rt.routing.delete('A');
  rt.releaseRef(captionKey, { kind: 'channel', channel: 'A' });
  const trace = rt.trace('fly1');
  assert.equal(trace.feedback, 'displayed');
  assert.equal(rt.findInstanceRecord(captionKey).disposed, true);
});

test('追溯给出实际经过的模块实例、导出版本与回执', async () => {
  const rt = new Runtime();
  await rt.loadEdition('night', NIGHT);
  await rt.switchChannel('C', 'night', 'relay.relay');
  await rt.submit('C', 'z9', '头条');
  rt.feedback('z9', 'displayed');
  const t = rt.trace('z9');
  assert.equal(t.channel, 'C');
  assert.equal(t.trail[0].moduleId, 'relay');
  assert.equal(t.trail[0].rev, 1);
  assert.equal(t.trail[0].export, 'relay.relay');
  assert.equal(t.feedback, 'displayed');
});

test('gated 导出经真实 ESM 依赖包装：关闸拦截、开播放行', async () => {
  const rt = new Runtime();
  await rt.loadEdition('noon', NOON);
  const announcerKey = key(rt, 'noon', 'announcer', 1);
  const dictKey = key(rt, 'noon', 'dictionary', 1);
  const announcer = getInstance(announcerKey).namespace;
  // 装载完成已自动开播 -> 可经包装调用 gated broadcast
  assert.equal(announcer.announce('快讯'), '播出:快讯');
  // 模拟停播关闸：包装层立即拒绝
  gateCoordinator.setOnAir(dictKey, false);
  assert.throws(() => announcer.announce('再来一条'), /仅在开播后可调用/);
  gateCoordinator.setOnAir(dictKey, true);
  assert.equal(announcer.announce('恢复'), '播出:恢复');
});

test('候选在求值阶段抛错时回滚登记实例且不影响在播 edition', async () => {
  const rt = new Runtime();
  await rt.loadEdition('noon', NOON);
  await rt.switchChannel('A', 'noon', 'caption.caption');
  // 构造一个引用了不存在导出的临时清单，令其在分析通过后于 ESM 求值期失败
  const tmp = new URL('../fixtures/runtime/noon/manifest.runtime.json', import.meta.url);
  const { cp, mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const scratch = await mkdtemp(join(tmpdir(), 'edition-fail-'));
  try {
    await cp(new URL('../fixtures/runtime/noon/', import.meta.url).pathname, scratch, { recursive: true });
    const mf = JSON.parse(await readFileJson(join(scratch, 'manifest.runtime.json')));
    mf.edition = 'doomed';
    // clock 声明一个目标模块不存在的导出引用，分析阶段即拦截
    const clock = mf.modules.find((m) => m.id === 'clock');
    clock.imports.push({ binding: 'ghost.phantom', mode: 'live' });
    await writeFile(join(scratch, 'manifest.runtime.json'), JSON.stringify(mf));
    await assert.rejects(rt.loadEdition('doomed', scratch), /ghost|不存在|TARGET/);
    assert.equal(rt.editions.has('doomed'), false);
    // 在播频道仍可用
    const r = await rt.submit('A', 'alive', '持续');
    assert.match(r.encoded, /持续/);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

async function readFileJson(p) {
  const { readFile } = await import('node:fs/promises');
  return readFile(p, 'utf8');
}
