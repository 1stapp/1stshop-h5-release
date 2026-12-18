#!/usr/bin/env node
/**
 * 出包前准备（商户 GitHub 仓库的 workflow 调用，设计 docs/native-app-design.md）：
 *   1. 用 SHOP_ID + APP_BUILD_KEY 向平台取这家店的 App 配置（名称、包名、版本号、图标、启动背景色、店铺网址）；
 *   2. web/（海外商城 H5 打包结果）复制成 www/，在 index.html 最前面注入 window.__1STSHOP_APP__；
 *   3. 写 capacitor.config.json；
 *   4. 用图标生成 assets/ 下的原图（给 @capacitor/assets 出各尺寸图标和启动图）。
 *
 * 用法：node scripts/prepare.mjs --platform android|ios
 * 环境变量：SHOP_ID、APP_BUILD_KEY（必填），BUILD_NUMBER（构建号，默认 1），API_BASE（默认取 template.json）
 * 结果另写进 $GITHUB_OUTPUT（bundle_id / version / build_number / app_name），后面的步骤用。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildInjectScript, injectIntoIndex, capacitorConfig, validateConfig } from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const platform = args[args.indexOf('--platform') + 1];

function fail(msg) {
  console.error(`\n::error::${msg}\n`);
  process.exit(1);
}

if (!['android', 'ios'].includes(platform)) fail('用法：node scripts/prepare.mjs --platform android|ios');

const shopId = String(process.env.SHOP_ID || '').trim();
const buildKey = String(process.env.APP_BUILD_KEY || '').trim();
if (!/^\d+$/.test(shopId)) fail('GitHub Secrets 里没有填 SHOP_ID（店铺 ID，在后台「App 上架」页可以看到）');
if (!buildKey) fail('GitHub Secrets 里没有填 APP_BUILD_KEY（出包密钥，在后台「App 上架」页生成）');

const template = fs.existsSync(path.join(ROOT, 'template.json'))
  ? JSON.parse(fs.readFileSync(path.join(ROOT, 'template.json'), 'utf8'))
  : {};
const apiBase = String(process.env.API_BASE || template.apiBase || '').replace(/\/+$/, '');
if (!/^https?:\/\//.test(apiBase)) fail('没有 API 地址（template.json 的 apiBase）');
const buildNumber = Math.max(1, parseInt(process.env.BUILD_NUMBER || '1', 10) || 1);

// ---------- 1. 取配置 ----------
console.log(`取店铺 ${shopId} 的 App 配置…`);
let res;
try {
  res = await fetch(`${apiBase}/api/public/native-app/${shopId}/build-config?platform=${platform}`, { headers: { 'X-App-Build-Key': buildKey } });
} catch (e) {
  fail(`连不上平台接口：${e.message}`);
}
const data = await res.json().catch(() => ({}));
if (!res.ok || !data.success) fail(data.message || `平台接口返回 ${res.status}`);
const problem = validateConfig(data);
if (problem) fail(problem);
console.log(`App：${data.appName}（${data.bundleId}）版本 ${data.version} 构建号 ${buildNumber}`);

// ---------- 2. www ----------
const webDir = path.join(ROOT, 'web');
if (!fs.existsSync(path.join(webDir, 'index.html'))) fail('模板里没有商城页面（web/index.html），请联系平台');
const wwwDir = path.join(ROOT, 'www');
fs.rmSync(wwwDir, { recursive: true, force: true });
fs.cpSync(webDir, wwwDir, { recursive: true });
const indexPath = path.join(wwwDir, 'index.html');
const inject = buildInjectScript({
  shopId: Number(data.shopId), platform, webUrl: data.webUrl || '', version: data.version, build: buildNumber,
});
fs.writeFileSync(indexPath, injectIntoIndex(fs.readFileSync(indexPath, 'utf8'), inject));

// ---------- 3. capacitor.config.json ----------
fs.writeFileSync(path.join(ROOT, 'capacitor.config.json'), JSON.stringify(capacitorConfig(data), null, 2));

// ---------- 4. 图标 / 启动图原图 ----------
console.log('下载图标…');
const iconRes = await fetch(data.iconUrl).catch((e) => fail(`下载图标失败：${e.message}`));
if (!iconRes.ok) fail(`下载图标失败：HTTP ${iconRes.status}`);
const iconBuf = Buffer.from(await iconRes.arrayBuffer());
const { default: sharp } = await import('sharp');
const meta = await sharp(iconBuf).metadata().catch(() => null);
if (!meta?.width) fail('图标不是有效的图片，请在后台换一张 PNG / JPG');
if (meta.width < 512 || meta.height < 512) fail(`图标太小（${meta.width}×${meta.height}），请换一张至少 1024×1024 的正方形图片`);

const bg = data.splashColor;
const assetsDir = path.join(ROOT, 'assets');
fs.rmSync(assetsDir, { recursive: true, force: true });
fs.mkdirSync(assetsDir, { recursive: true });
const square = (size) => sharp(iconBuf).resize(size, size, { fit: 'contain', background: bg });
// iOS 图标不能有透明（App Store 拒收），铺在启动背景色上
await square(1024).flatten({ background: bg }).png().toFile(path.join(assetsDir, 'icon-only.png'));
// Android 自适应图标：前景缩到安全区（中间约 66%），背景是纯色
const fg = await sharp(iconBuf).resize(680, 680, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
  .composite([{ input: fg, gravity: 'center' }]).png().toFile(path.join(assetsDir, 'icon-foreground.png'));
await sharp({ create: { width: 1024, height: 1024, channels: 4, background: bg } }).png().toFile(path.join(assetsDir, 'icon-background.png'));
// 启动图：背景色中间放图标
const splashIcon = await square(560).png().toBuffer();
for (const name of ['splash.png', 'splash-dark.png']) {
  await sharp({ create: { width: 2732, height: 2732, channels: 4, background: bg } })
    .composite([{ input: splashIcon, gravity: 'center' }]).png().toFile(path.join(assetsDir, name));
}

// ---------- 输出给后面的步骤 ----------
const out = process.env.GITHUB_OUTPUT;
if (out) {
  fs.appendFileSync(out, [
    `bundle_id=${data.bundleId}`,
    `version=${data.version}`,
    `build_number=${buildNumber}`,
    `splash_color=${bg}`,
  ].join('\n') + '\n');
}
console.log('准备完成');
