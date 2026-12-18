#!/usr/bin/env node
/**
 * `npx cap add` 之后改原生工程（商户 workflow 调用）：版本号、签名、权限、隐私说明。
 * 用法：node scripts/patch-native.mjs --platform android|ios
 * 环境变量：BUILD_NUMBER（构建号）。版本名、App 名称读 capacitor.config.json / template 注入的 www。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { patchGradle, patchAndroidManifest, patchInfoPlist, patchPbxproj } from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const platform = args[args.indexOf('--platform') + 1];
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'capacitor.config.json'), 'utf8'));
const index = fs.readFileSync(path.join(ROOT, 'www', 'index.html'), 'utf8');
const version = /"version":"(\d+\.\d+\.\d+)"/.exec(index)?.[1];
const build = Math.max(1, parseInt(process.env.BUILD_NUMBER || '1', 10) || 1);
if (!version) throw new Error('www/index.html 里没有注入的版本号，先运行 prepare.mjs');

const edit = (rel, fn) => {
  const p = path.join(ROOT, rel);
  fs.writeFileSync(p, fn(fs.readFileSync(p, 'utf8')));
  console.log(`已修改 ${rel}`);
};

if (platform === 'android') {
  edit('android/app/build.gradle', (s) => patchGradle(s, { versionName: version, versionCode: build }));
  edit('android/app/src/main/AndroidManifest.xml', patchAndroidManifest);
} else if (platform === 'ios') {
  edit('ios/App/App/Info.plist', (s) => patchInfoPlist(s, cfg.appName));
  edit('ios/App/App.xcodeproj/project.pbxproj', (s) => patchPbxproj(s, { version, build }));
} else {
  throw new Error('用法：node scripts/patch-native.mjs --platform android|ios');
}
