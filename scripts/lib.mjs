// prepare.mjs / patch-native.mjs 共用的纯函数（scripts/lib.test.mjs 测）

const BUNDLE_ID_RE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;

/** 平台返回的配置再查一遍（会拼进 gradle / plist / html，格式不对直接停） */
export function validateConfig(d) {
  if (!d || typeof d !== 'object') return '平台返回的配置不对';
  if (!/^\d+$/.test(String(d.shopId))) return '平台返回的店铺 ID 不对';
  if (!BUNDLE_ID_RE.test(String(d.bundleId || ''))) return '包名格式不对，请在后台「App 上架」修改';
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(String(d.version || ''))) return '版本号格式不对，请在后台「App 上架」修改';
  if (!/^#[0-9a-fA-F]{6}$/.test(String(d.splashColor || ''))) return '启动背景色格式不对';
  if (!String(d.appName || '').trim()) return '没有 App 名称';
  if (!/^https:\/\//.test(String(d.iconUrl || ''))) return '没有 App 图标';
  if (d.webUrl && !/^https:\/\/[^/\s"'<>]+$/.test(String(d.webUrl))) return '店铺网址格式不对';
  return null;
}

/** 注入到 index.html 的脚本：商城 utils/nativeApp.ts 读 window.__1STSHOP_APP__。JSON 里的 < 转义，防止提前结束 script */
export function buildInjectScript(cfg) {
  const json = JSON.stringify(cfg).replace(/</g, '\\u003c');
  return `<script>window.__1STSHOP_APP__=${json};</script>`;
}

/** 放在 <head> 最前面：要比 index.html 里判断 viewport-fit 的脚本先执行 */
export function injectIntoIndex(html, script) {
  if (html.includes('window.__1STSHOP_APP__=')) throw new Error('index.html 已经注入过');
  const m = /<head[^>]*>/i.exec(html);
  if (!m) throw new Error('index.html 里没有 <head>');
  const at = m.index + m[0].length;
  return html.slice(0, at) + script + html.slice(at);
}

export function capacitorConfig(d) {
  return {
    appId: d.bundleId,
    appName: d.appName,
    webDir: 'www',
    backgroundColor: d.splashColor,
    // 商城的自绘顶部按「没有状态栏」写的：iOS 让内容避开状态栏 / 刘海，Android 由 SystemBars 按 viewport 处理
    ios: { contentInset: 'always', backgroundColor: d.splashColor, limitsNavigationsToAppBoundDomains: false },
    android: { backgroundColor: d.splashColor, allowMixedContent: false },
    plugins: {
      SplashScreen: { launchShowDuration: 1200, backgroundColor: d.splashColor, showSpinner: false },
      SystemBars: { insetsHandling: 'native' },
    },
  };
}

const xmlEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** android/app/build.gradle：版本号 + 用环境变量里的上传密钥签名 release 包 */
export function patchGradle(src, { versionName, versionCode }) {
  let out = src
    .replace(/versionCode\s+\d+/, `versionCode ${Number(versionCode)}`)
    .replace(/versionName\s+"[^"]*"/, `versionName "${versionName}"`);
  if (!out.includes('signingConfigs {')) {
    out = out.replace(/(\n\s*)buildTypes\s*\{\s*\n(\s*)release\s*\{/, (_, nl, ind) =>
      `${nl}signingConfigs {${nl}    release {${nl}        if (System.getenv("ANDROID_KEYSTORE_PATH")) {${nl}            storeFile file(System.getenv("ANDROID_KEYSTORE_PATH"))${nl}            storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")${nl}            keyAlias System.getenv("ANDROID_KEY_ALIAS")${nl}            keyPassword System.getenv("ANDROID_KEY_PASSWORD")${nl}        }${nl}    }${nl}}${nl}buildTypes {\n${ind}release {\n${ind}    signingConfig signingConfigs.release`);
  }
  if (!out.includes('signingConfig signingConfigs.release')) throw new Error('build.gradle 结构变了，没加上签名配置');
  return out;
}

const ANDROID_PERMISSIONS = [
  'android.permission.ACCESS_COARSE_LOCATION', // 收货地址「智能定位」
  'android.permission.ACCESS_FINE_LOCATION',
  'android.permission.CAMERA',                 // 上传头像 / 评价图片时拍照
];

export function patchAndroidManifest(src) {
  const add = ANDROID_PERMISSIONS.filter((p) => !src.includes(`"${p}"`))
    .map((p) => `    <uses-permission android:name="${p}" />`).join('\n');
  if (!add) return src;
  return src.replace(/<\/manifest>\s*$/, `${add}\n</manifest>\n`);
}

const IOS_KEYS = (appName) => ({
  ITSAppUsesNonExemptEncryption: false, // 只用 HTTPS，不用问出口合规
  NSCameraUsageDescription: `${appName} uses the camera so you can take photos for your profile or reviews.`,
  NSPhotoLibraryUsageDescription: `${appName} accesses your photos so you can upload a profile picture or review images.`,
  NSLocationWhenInUseUsageDescription: `${appName} uses your location to fill in your delivery address.`,
});

/** ios/App/App/Info.plist：加隐私说明、出口合规；iPhone 只竖屏 */
export function patchInfoPlist(src, appName) {
  let out = src;
  for (const [k, v] of Object.entries(IOS_KEYS(appName))) {
    if (out.includes(`<key>${k}</key>`)) continue;
    const val = typeof v === 'boolean' ? (v ? '<true/>' : '<false/>') : `<string>${xmlEscape(v)}</string>`;
    out = out.replace(/<\/dict>\s*<\/plist>\s*$/, `\t<key>${k}</key>\n\t${val}\n</dict>\n</plist>\n`);
  }
  out = out.replace(
    /(<key>UISupportedInterfaceOrientations<\/key>\s*<array>)[\s\S]*?(<\/array>)/,
    '$1\n\t\t<string>UIInterfaceOrientationPortrait</string>\n\t$2',
  );
  return out;
}

/** ios/App/App.xcodeproj/project.pbxproj：版本号、构建号 */
export function patchPbxproj(src, { version, build }) {
  return src
    .replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${version};`)
    .replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${Number(build)};`);
}
