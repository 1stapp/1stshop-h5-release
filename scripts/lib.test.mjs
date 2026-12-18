// node --test scripts/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validateConfig, buildInjectScript, injectIntoIndex, capacitorConfig, patchGradle, patchAndroidManifest, patchInfoPlist, patchPbxproj,
} from './lib.mjs';

const OK = { shopId: 1, appName: 'Demo', bundleId: 'com.demo.shop', version: '1.2.3', iconUrl: 'https://x/i.png', splashColor: '#ffffff', webUrl: 'https://demo.example.com' };

test('validateConfig', () => {
  assert.equal(validateConfig(OK), null);
  assert.ok(validateConfig({ ...OK, bundleId: 'com.demo";evil' }));
  assert.ok(validateConfig({ ...OK, version: '1.0' }));
  assert.ok(validateConfig({ ...OK, splashColor: 'red' }));
  assert.ok(validateConfig({ ...OK, webUrl: 'https://a.com/"><script>' }));
  assert.equal(validateConfig({ ...OK, webUrl: '' }), null);
});

test('注入脚本放在 head 最前面，转义 <', () => {
  const s = buildInjectScript({ shopId: 1, webUrl: 'https://a.com/</script>' });
  assert.ok(!s.slice(8, -9).includes('</script>'));
  const html = injectIntoIndex('<!DOCTYPE html><html><head>\n<meta charset="UTF-8"><script>var coverSupport=1</script></head></html>', s);
  assert.ok(html.indexOf('__1STSHOP_APP__') < html.indexOf('coverSupport'));
  assert.throws(() => injectIntoIndex(html, s));
});

test('capacitor 配置', () => {
  const c = capacitorConfig(OK);
  assert.equal(c.appId, 'com.demo.shop');
  assert.equal(c.webDir, 'www');
  assert.equal(c.ios.contentInset, 'always');
});

const GRADLE = `android {
    defaultConfig {
        applicationId "com.getcapacitor.app"
        versionCode 1
        versionName "1.0"
    }
    buildTypes {
        release {
            minifyEnabled true
        }
    }
}`;

test('gradle：版本号和签名', () => {
  const out = patchGradle(GRADLE, { versionName: '1.2.3', versionCode: 42 });
  assert.match(out, /versionCode 42/);
  assert.match(out, /versionName "1\.2\.3"/);
  assert.match(out, /signingConfigs \{/);
  assert.match(out, /release \{\n\s+signingConfig signingConfigs\.release/);
  assert.match(out, /storeFile file\(System\.getenv\("ANDROID_KEYSTORE_PATH"\)\)/);
  // 再跑一次不重复加
  assert.equal(patchGradle(out, { versionName: '1.2.3', versionCode: 42 }).match(/signingConfigs \{/g).length, 1);
});

test('AndroidManifest 加权限，不重复', () => {
  const src = '<manifest>\n    <uses-permission android:name="android.permission.INTERNET" />\n</manifest>\n';
  const out = patchAndroidManifest(src);
  assert.match(out, /ACCESS_FINE_LOCATION/);
  assert.match(out, /CAMERA/);
  assert.equal(patchAndroidManifest(out), out);
});

test('Info.plist：隐私说明、出口合规、iPhone 竖屏', () => {
  const src = `<plist version="1.0">
<dict>
	<key>UISupportedInterfaceOrientations</key>
	<array>
		<string>UIInterfaceOrientationPortrait</string>
		<string>UIInterfaceOrientationLandscapeLeft</string>
	</array>
	<key>UISupportedInterfaceOrientations~ipad</key>
	<array>
		<string>UIInterfaceOrientationPortrait</string>
		<string>UIInterfaceOrientationLandscapeLeft</string>
	</array>
</dict>
</plist>
`;
  const out = patchInfoPlist(src, 'A & B');
  assert.match(out, /<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/);
  assert.match(out, /A &amp; B uses the camera/);
  const iphone = /<key>UISupportedInterfaceOrientations<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(out)[1];
  assert.ok(!iphone.includes('Landscape'));
  const ipad = /<key>UISupportedInterfaceOrientations~ipad<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(out)[1];
  assert.ok(ipad.includes('Landscape'));
  assert.equal(patchInfoPlist(out, 'A & B'), out);
});

test('pbxproj 版本号', () => {
  const out = patchPbxproj('MARKETING_VERSION = 1.0;\nCURRENT_PROJECT_VERSION = 1;\nMARKETING_VERSION = 1.0;', { version: '2.0.1', build: 7 });
  assert.equal((out.match(/MARKETING_VERSION = 2\.0\.1;/g) || []).length, 2);
  assert.match(out, /CURRENT_PROJECT_VERSION = 7;/);
});

// 模板里的 build.gradle / Info.plist 要和上面的假设对得上（Capacitor 升级后结构变了这里会失败）
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
test('真实 Capacitor 模板能改', { skip: !fs.existsSync(path.join(ROOT, 'android/app/build.gradle')) }, () => {
  const g = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle'), 'utf8');
  assert.match(patchGradle(g, { versionName: '1.0.0', versionCode: 3 }), /signingConfig signingConfigs\.release/);
});
