// Builds the Android apps (APK) for customers and technicians.
//
//   CUSTOMER_URL=https://my.yourisp.com FIELD_URL=https://admin.yourisp.com/field node build.mjs [customer|field]
//
// Each app is a thin Android shell that opens your live portal, so portal updates reach phones
// without a new APK. Release builds need HTTPS URLs; http:// works for testing on your Wi-Fi only.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const ROOT = new URL('.', import.meta.url).pathname;
const LAN = process.env.LAN_IP || '192.168.18.6';
const VERSION = process.env.APP_VERSION || '1.0.0';
const VERSION_CODE = Number(process.env.APP_VERSION_CODE || 1);
const APPS = {
  customer: {
    appId: process.env.CUSTOMER_APP_ID || 'np.isp.myinternet',
    appName: process.env.CUSTOMER_APP_NAME || 'My Internet',
    url: process.env.CUSTOMER_URL || `http://${LAN}:5174`,
    color: '#4f46e5',
    permissions: [],
  },
  field: {
    appId: process.env.FIELD_APP_ID || 'np.isp.field',
    appName: process.env.FIELD_APP_NAME || 'ISP Field',
    url: process.env.FIELD_URL || `http://${LAN}:5183/field`,
    color: '#0f766e',
    permissions: ['android.permission.CAMERA', 'android.permission.ACCESS_FINE_LOCATION', 'android.permission.ACCESS_COARSE_LOCATION'],
  },
};

const env = { ...process.env, ANDROID_HOME: process.env.ANDROID_HOME || join(homedir(), 'Library/Android/sdk') };
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, env, stdio: 'inherit' });

function offlinePage(a) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${a.appName}</title><style>body{font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;background:#f8fafc;color:#0f172a;text-align:center}
button{margin-top:16px;padding:10px 20px;border:0;border-radius:10px;background:${a.color};color:#fff;font-size:16px}</style></head>
<body><div><h2>${a.appName}</h2><p>Can't reach the server. Check your internet connection.</p><button onclick="location.href='${a.url}'">Try again</button></div></body></html>`;
}

/** One signing key for all apps, made once. Back up mobile/keystore: Android won't update an app signed with a different key. */
function keystore() {
  const dir = join(ROOT, 'keystore');
  const props = join(dir, 'keystore.properties');
  if (existsSync(props)) return Object.fromEntries(readFileSync(props, 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const pass = randomBytes(18).toString('base64url');
  const file = join(dir, 'release.jks');
  run('keytool', ['-genkeypair', '-v', '-keystore', file, '-storetype', 'PKCS12', '-alias', 'isp', '-keyalg', 'RSA', '-keysize', '4096', '-validity', '10000', '-storepass', pass, '-keypass', pass, '-dname', 'CN=ISP Apps, O=ISP, C=NP'], dir);
  writeFileSync(props, `storeFile=${file}\nstorePassword=${pass}\nkeyAlias=isp\nkeyPassword=${pass}\n`, { mode: 0o600 });
  return { storeFile: file, storePassword: pass, keyAlias: 'isp', keyPassword: pass };
}

function patchAndroid(dir, a, ks) {
  const manifest = join(dir, 'android/app/src/main/AndroidManifest.xml');
  let m = readFileSync(manifest, 'utf8');
  for (const p of a.permissions) if (!m.includes(`"${p}"`)) m = m.replace('</manifest>', `    <uses-permission android:name="${p}" />\n</manifest>`);
  if (a.permissions.includes('android.permission.CAMERA') && !m.includes('android.hardware.camera')) m = m.replace('</manifest>', '    <uses-feature android:name="android.hardware.camera" android:required="false" />\n</manifest>');
  writeFileSync(manifest, m);
  const gradle = join(dir, 'android/app/build.gradle');
  let g = readFileSync(gradle, 'utf8');
  g = g.replace(/versionCode \d+/, `versionCode ${VERSION_CODE}`).replace(/versionName "[^"]*"/, `versionName "${VERSION}"`);
  if (!g.includes('signingConfigs {')) {
    // The passwords stay in mobile/keystore/keystore.properties (not in git), read at build time.
    const propsPath = join(ROOT, 'keystore/keystore.properties');
    g = g.replace(/android \{/, `def ksProps = new Properties()\ndef ksFile = file(${JSON.stringify(propsPath)})\nif (ksFile.exists()) ksProps.load(new FileInputStream(ksFile))\n\nandroid {\n    signingConfigs {\n        release {\n            storeFile ksProps['storeFile'] ? file(ksProps['storeFile']) : null\n            storePassword ksProps['storePassword']\n            keyAlias ksProps['keyAlias']\n            keyPassword ksProps['keyPassword']\n        }\n    }`);
    void ks;
    g = g.replace(/buildTypes \{\s*release \{/, 'buildTypes {\n        release {\n            signingConfig signingConfigs.release');
  }
  writeFileSync(gradle, g);
}

function build(name) {
  const a = APPS[name];
  const dir = join(ROOT, name);
  mkdirSync(join(dir, 'www'), { recursive: true });
  writeFileSync(join(dir, 'www/index.html'), offlinePage(a));
  // The Capacitor CLI wants a package.json beside its config; the packages themselves come from mobile/node_modules.
  const deps = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).dependencies;
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `isp-mobile-${name}`, private: true, version: VERSION, dependencies: deps }, null, 2));
  const http = a.url.startsWith('http://');
  writeFileSync(
    join(dir, 'capacitor.config.json'),
    JSON.stringify({ appId: a.appId, appName: a.appName, webDir: 'www', server: { url: a.url, cleartext: http, errorPath: 'index.html' }, android: { allowMixedContent: false, backgroundColor: '#ffffff' } }, null, 2),
  );
  const cap = join(ROOT, 'node_modules/.bin/cap');
  if (!existsSync(join(dir, 'android'))) run(cap, ['add', 'android'], dir);
  else run(cap, ['sync', 'android'], dir);
  patchAndroid(dir, a, keystore());
  run('./gradlew', ['--no-daemon', '-q', 'assembleRelease'], join(dir, 'android'));
  mkdirSync(join(ROOT, 'dist'), { recursive: true });
  const out = join(ROOT, 'dist', `${a.appName.replace(/\s+/g, '-')}-${VERSION}${http ? '-test' : ''}.apk`);
  copyFileSync(join(dir, 'android/app/build/outputs/apk/release/app-release.apk'), out);
  console.log(`\n${a.appName}: ${out}\n  opens ${a.url}${http ? '  (http: for testing on your Wi-Fi; GPS and camera need https)' : ''}`);
}

const which = process.argv[2];
for (const name of which ? [which] : Object.keys(APPS)) build(name);
