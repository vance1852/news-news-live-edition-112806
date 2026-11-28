import assert from 'node:assert/strict';
import test from 'node:test';
import {update} from './plugins/dictionary-v1.mjs';
import {caption as normalize} from './plugins/normalize-v1.mjs';
import {caption as line} from './plugins/line-v2.mjs';

test('样本插件声明的固定值和实时绑定在原生 ESM 中可观察', () => {
  try {
    const initial = line('记者乙').opening;
    update('转接二号站');
    assert.equal(normalize(' 记者甲 '), '转接二号站 · 记者甲');
    assert.deepEqual(line('记者乙'), {opening: initial, actual: '转接二号站', text: '记者乙'});
  } finally {
    update('连线准备中');
  }
});

test('样本中两个互读导出的插件在原生 ESM 加载时不可用', async () => {
  await assert.rejects(import('./plugins/normalize-v2.mjs'), ReferenceError);
});
