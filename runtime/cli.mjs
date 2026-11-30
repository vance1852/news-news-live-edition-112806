#!/usr/bin/env node
// 场务统一入口（仅本地可信合成模块）：
//   load <edition> <dir>            导入下一套本地插件（候选版，先做可装载分析）
//   run <channel> <edition> <entry> 按频道切换到正在运行的实例（先实证后改路由）
//   cancel <channel>                取消候选切换，保持旧实例当班
//   submit <channel> <item> <text>  提交字幕，记录实际经过的实例/版本
//   feedback <item> <encoded|displayed|pending>  节目端反馈
//   trace <item>                    从一条字幕查出实例、导出版本与回执
//   status                          当前 edition、路由、在途字幕与引用计数
//   retire <edition>                退场：仅回收无实际送达/在途使用方的实例
//   analyze <dir>                   只做装载分析，不实际加载
import { Runtime } from './runtime.mjs';
import { analyzeLoadability } from './analyzer.mjs';
import { readFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';

const runtime = new Runtime();
const out = (v) => console.log(JSON.stringify(v, null, 2));

async function readManifest(dir) {
  const full = isAbsolute(dir) ? dir : join(process.cwd(), dir);
  return JSON.parse(await readFile(join(full, 'manifest.runtime.json'), 'utf8'));
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  switch (cmd) {
    case 'load': {
      const [edition, dir] = args;
      const ed = await runtime.loadEdition(edition, dir);
      out({ ok: true, loaded: edition, initOrder: ed.analysis.initOrder,
            coexistentGroups: ed.analysis.coexistentGroups });
      break;
    }
    case 'analyze': {
      const manifest = await readManifest(args[0]);
      out(analyzeLoadability(manifest.modules));
      break;
    }
    case 'run': {
      const [channel, edition, entry] = args;
      out(await runtime.switchChannel(channel, edition, entry));
      break;
    }
    case 'cancel': {
      out(runtime.cancelSwitch(args[0]));
      break;
    }
    case 'submit': {
      const [channel, item, ...textParts] = args;
      out(await runtime.submit(channel, item, textParts.join(' ')));
      break;
    }
    case 'feedback': {
      out(runtime.feedback(args[0], args[1]));
      break;
    }
    case 'trace': {
      out(runtime.trace(args[0]));
      break;
    }
    case 'status': {
      out(runtime.status());
      break;
    }
    case 'retire': {
      out(await runtime.retireEdition(args[0]));
      break;
    }
    default:
      console.error('未知命令；可用: load analyze run cancel submit feedback trace status retire');
      process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(JSON.stringify({ ok: false, code: e.code || 'ERROR', message: e.message }, null, 2));
  process.exitCode = 1;
});
