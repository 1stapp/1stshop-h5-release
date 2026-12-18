#!/usr/bin/env node
/**
 * 出包成功后告诉平台（后台「平台参数设置」Apple / Google 标签页的上架进度里「出包」自动打勾）。
 *
 * 用法：node scripts/report.mjs --platform android|ios
 * 环境变量：SHOP_ID、APP_BUILD_KEY、BUILD_NUMBER、VERSION（prepare.mjs 输出的版本号），API_BASE（默认取 template.json）
 * 只是记录：失败只打警告，不让整个出包失败。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const platform = args[args.indexOf('--platform') + 1];

async function main() {
  if (!['android', 'ios'].includes(platform)) throw new Error('usage: node scripts/report.mjs --platform android|ios');
  const shopId = String(process.env.SHOP_ID || '').trim();
  const buildKey = String(process.env.APP_BUILD_KEY || '').trim();
  const template = fs.existsSync(path.join(ROOT, 'template.json'))
    ? JSON.parse(fs.readFileSync(path.join(ROOT, 'template.json'), 'utf8'))
    : {};
  const apiBase = String(process.env.API_BASE || template.apiBase || '').replace(/\/+$/, '');
  if (!/^\d+$/.test(shopId) || !buildKey || !/^https?:\/\//.test(apiBase)) throw new Error('missing SHOP_ID / APP_BUILD_KEY / API base');
  const res = await fetch(`${apiBase}/api/public/native-app/${shopId}/build-result`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-App-Build-Key': buildKey },
    body: JSON.stringify({ platform, version: process.env.VERSION || '', buildNumber: process.env.BUILD_NUMBER || '' }),
  });
  if (!res.ok) throw new Error(`platform API returned ${res.status}`);
  console.log('Reported the successful build to 1stShop.');
}

main().catch((e) => {
  console.log(`::warning::Could not report the build to 1stShop (the build itself succeeded): ${e.message}`);
});
