// Regression tests for the 2026-12 full review (docs/review-2026-12-08.md).
import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { maskFiles } from '../src/commands/mask.js';
import { protectSecrets } from '../src/commands/protect.js';
import { restoreFromMasked } from '../src/commands/restore.js';
import { performRollback } from '../src/services/rollbackService.js';
import { scanProject } from '../src/detectors/scanner.js';
import { detectProjectType } from '../src/utils/detector.js';
import { handleHookInput, hookMapPath } from '../src/services/hookExec.js';

let passed = 0;
const ok = (name) => { passed++; console.log(`✅ PASS: ${name}`); };
const tmp = (prefix = 'blinder-rv-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const write = (root, rel, body) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), body);
};
const SECRET = 'sk_live_' + '51HqLyjWDarjtT1zdp7dcXyZ';

// H1/H2/H3: masked copy never carries nested env files, key material or symlinks
{
  const repo = tmp();
  write(repo, 'package.json', '{"name":"x"}');
  write(repo, 'src/pay.js', `const k = "${SECRET}";\n`);
  write(repo, 'apps/web/.env', `KEY=${SECRET}\n`);
  write(repo, 'certs/server.key', 'PRIVATE KEY\n');
  write(repo, 'ios/AuthKey_ABC.p8', 'p8\n');
  write(repo, 'android/app/google-services.json', '{"project_info":{}}\n');
  write(repo, 'android/keystore.properties', 'storePassword=hunter2hunter2\n');
  write(repo, 'admin/firebase-adminsdk-abc.json', '{"type":"service_account"}\n');
  const outside = path.join(tmp('blinder-out-'), 'outside.txt');
  fs.writeFileSync(outside, 'outside secret\n');
  fs.symlinkSync(outside, path.join(repo, 'src/link.txt'));

  await maskFiles(repo, { yes: true });
  const masked = path.join(repo, `maskedProject_${path.basename(repo)}`);
  for (const rel of ['apps/web/.env', 'certs/server.key', 'ios/AuthKey_ABC.p8', 'src/link.txt',
    'android/app/google-services.json', 'android/keystore.properties', 'admin/firebase-adminsdk-abc.json']) {
    assert.ok(!fs.existsSync(path.join(masked, rel)), `${rel} must not be copied`);
  }
  assert.ok(!fs.readFileSync(path.join(masked, 'src/pay.js'), 'utf8').includes(SECRET));
  const map = JSON.parse(fs.readFileSync(path.join(repo, '.blinder_maps', `${path.basename(masked)}.json`), 'utf8'));
  assert.ok(!('undefined' in map.mappings), 'sensitive-file warnings must not become mappings');
  assert.ok(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8').includes('.blinder_maps/'), 'mask gitignores the map');
  ok('mask excludes nested env / key files / platform sensitive files / symlinks, no undefined mapping, map gitignored');

  // MED: restore never clobbers an "added" file that already exists in the repo,
  // and unmasks tokens in genuinely new files.
  write(masked, 'apps/web/.env', 'AGENT_WROTE=1\n');
  write(masked, 'src/new.js', 'const k = "__BLINDER_STRIPE_LIVE_SECRET_KEY__";\n');
  await restoreFromMasked(repo, { yes: true });
  assert.strictEqual(fs.readFileSync(path.join(repo, 'apps/web/.env'), 'utf8'), `KEY=${SECRET}\n`);
  assert.strictEqual(fs.readFileSync(path.join(repo, 'src/new.js'), 'utf8'), `const k = "${SECRET}";\n`);
  assert.ok(fs.existsSync(path.join(masked, 'apps/web/.env')), 'conflict → masked copy kept for manual merge');
  ok('restore keeps existing repo files, unmasks new files, keeps masked copy on conflict');
}

// React: the .env key carries the bundler prefix the rewritten code reads
for (const [tool, deps, rel, expectEnv, expectSrc] of [
  ['vite', { react: '^18', vite: '^5' }, 'src/config.js', 'VITE_STRIPE_LIVE_SECRET_KEY', 'import.meta.env.VITE_STRIPE_LIVE_SECRET_KEY'],
  ['cra', { react: '^18', 'react-scripts': '5' }, 'src/config.js', 'REACT_APP_STRIPE_LIVE_SECRET_KEY', 'process.env.REACT_APP_STRIPE_LIVE_SECRET_KEY'],
  ['next client', { react: '^18', next: '14' }, 'pages/index.js', 'NEXT_PUBLIC_STRIPE_LIVE_SECRET_KEY', 'process.env.NEXT_PUBLIC_STRIPE_LIVE_SECRET_KEY'],
  ['next server', { react: '^18', next: '14' }, 'pages/api/pay.js', 'STRIPE_LIVE_SECRET_KEY=', 'process.env.STRIPE_LIVE_SECRET_KEY']
]) {
  const repo = tmp();
  write(repo, 'package.json', JSON.stringify({ name: 'x', dependencies: deps }));
  write(repo, rel, `export const k = "${SECRET}";\n`);
  const project = await detectProjectType(repo);
  await protectSecrets(repo, await scanProject(repo, project.platforms, {}),
    { mode: 'auto', yes: true, dryRun: false, platforms: project.platforms });
  const env = fs.readFileSync(path.join(repo, '.env'), 'utf8');
  assert.ok(env.startsWith(expectEnv.endsWith('=') ? expectEnv : `${expectEnv}=`), `${tool}: .env key ${env.trim()}`);
  assert.ok(fs.readFileSync(path.join(repo, rel), 'utf8').includes(`(${expectSrc} || "")`), `${tool}: accessor`);
  assert.ok(!env.includes('VITE_VITE_') && !env.includes('REACT_APP_REACT_APP_'));
}
ok('React .env keys match the prefixed accessor (Vite / CRA / Next client & server)');

// Existing .env key with a different value is never reused for a new secret
{
  const repo = tmp();
  write(repo, 'package.json', '{"name":"x"}');
  write(repo, '.env', 'STRIPE_LIVE_SECRET_KEY=someone_elses_value\n');
  write(repo, 'src/a.js', `const a = "${SECRET}";\n`);
  const project = await detectProjectType(repo);
  await protectSecrets(repo, await scanProject(repo, project.platforms, {}),
    { mode: 'auto', yes: true, dryRun: false, platforms: project.platforms });
  const env = fs.readFileSync(path.join(repo, '.env'), 'utf8');
  assert.ok(env.includes('STRIPE_LIVE_SECRET_KEY=someone_elses_value'));
  assert.ok(env.includes(`STRIPE_LIVE_SECRET_KEY_2=${SECRET}`));
  assert.ok(fs.readFileSync(path.join(repo, 'src/a.js'), 'utf8').includes('process.env.STRIPE_LIVE_SECRET_KEY_2'));
  ok('same-name .env key with another value → new secret gets a suffixed name');
}

// iOS: Blinder's own plist tokens are not re-detected; .xcconfig is detection-only
{
  const repo = tmp();
  write(repo, 'App.xcodeproj/project.pbxproj', '// dummy\n');
  write(repo, 'App/Info.plist', `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>KakaoAppKey</key><string>__BLINDER_ENV_KAKAO_APP_KEY_2__</string>
<key>OAuth2ClientId</key><string>__BLINDER_ENV_OAUTH2_CLIENT_ID__</string>
</dict></plist>
`);
  write(repo, 'App/Config.xcconfig', `STRIPE_KEY = ${SECRET}\n`);
  const project = await detectProjectType(repo);
  const res = (await scanProject(repo, project.platforms, {})).filter(r => !r.isSensitiveFile);
  assert.ok(!res.some(r => r.file.endsWith('Info.plist')), `tokens re-detected: ${JSON.stringify(res.map(r => r.match))}`);
  const xc = res.filter(r => r.file.endsWith('.xcconfig'));
  assert.ok(xc.length > 0 && xc.every(r => r.isFixable === false), 'xcconfig detected but not fixable');
  ok('plist __BLINDER_ENV_* tokens not re-detected; xcconfig detection-only');
}

// H5/H6: accessor holds no secret; a second blind keeps earlier migrations
{
  const repo = tmp();
  write(repo, 'package.json', '{"name":"x"}');
  write(repo, 'src/a.js', `const a = "${SECRET}";\n`);
  const project = await detectProjectType(repo);
  const run = async () => protectSecrets(repo, await scanProject(repo, project.platforms, {}),
    { mode: 'auto', yes: true, dryRun: false, platforms: project.platforms });

  await run();
  assert.ok(!fs.readFileSync(path.join(repo, 'src/a.js'), 'utf8').includes(SECRET), 'no secret fallback in source');

  const SECRET2 = 'ghp_' + 'Zq8vK2mN5pR7tW1xY4bC6dF9hJ3kL5mN7pQ9';
  write(repo, 'src/b.js', `const b = "${SECRET2}";\n`);
  await run();
  const meta = JSON.parse(fs.readFileSync(path.join(repo, '.blinder_protect.json'), 'utf8'));
  assert.deepStrictEqual([...new Set(meta.migrations.map(m => m.file))].sort(), ['src/a.js', 'src/b.js']);

  await performRollback(repo, {});
  assert.strictEqual(fs.readFileSync(path.join(repo, 'src/a.js'), 'utf8'), `const a = "${SECRET}";\n`);
  assert.strictEqual(fs.readFileSync(path.join(repo, 'src/b.js'), 'utf8'), `const b = "${SECRET2}";\n`);
  ok('blind twice → metadata merged, rollback restores both runs');
}

// H7 + MED: ObjC #define detected; parent dir named "test" doesn't downgrade
{
  const parent = path.join(tmp(), 'test');
  const repo = path.join(parent, 'app');
  write(repo, 'App/Config.h', '#import <Foundation/Foundation.h>\n#define API_BASE_SECRET @"Zq8vK2mN5pR7tW1xY4bC6dF9"\n');
  write(repo, 'App.xcodeproj/project.pbxproj', '// dummy\n');
  write(repo, 'package.json', '{"name":"x"}');
  write(repo, 'src/pay.js', `const stripeKey = "${SECRET}";\n`);
  const project = await detectProjectType(repo);
  const res = await scanProject(repo, project.platforms, {});
  assert.ok(res.some(r => r.envVarName === 'API_BASE_SECRET'), '#define secret detected');
  const stripe = res.find(r => r.file === 'src/pay.js');
  assert.ok(stripe && !stripe.isTestKey && stripe.severity === 'CRITICAL', 'not downgraded by parent dir');
  ok('ObjC #define detected and parent "test" dir ignored');
}

// H4: hook updatedInput carries every original field (it replaces tool_input)
{
  const repo = tmp();
  write(repo, 'src/config.js', `const key = "${SECRET}";\n`);
  const mapFile = hookMapPath(repo);
  fs.mkdirSync(path.dirname(mapFile), { recursive: true });
  fs.writeFileSync(mapFile, JSON.stringify({
    version: '1.0', createdAt: '', projectRoot: repo, maskDir: '.blinder_shadow',
    mappings: { K: { originalValue: SECRET, redactedTag: '__BLINDER_K__', files: ['src/config.js'] } },
    fileHashes: {}, allFiles: []
  }));
  const file = path.join(repo, 'src/config.js');
  const read = handleHookInput({ hook_event_name: 'PreToolUse', tool_name: 'Read', cwd: repo,
    tool_input: { file_path: file, offset: 1, limit: 5 } }, repo);
  assert.strictEqual(read.hookSpecificOutput.updatedInput.offset, 1);
  assert.strictEqual(read.hookSpecificOutput.updatedInput.limit, 5);

  const edit = handleHookInput({ hook_event_name: 'PreToolUse', tool_name: 'Edit', cwd: repo,
    tool_input: { file_path: file, old_string: 'const key', new_string: 'let key = "__BLINDER_K__"', replace_all: false } }, repo);
  const ui = edit.hookSpecificOutput.updatedInput;
  assert.strictEqual(ui.file_path, file);
  assert.strictEqual(ui.old_string, 'const key');
  assert.strictEqual(ui.new_string, `let key = "${SECRET}"`);
  assert.strictEqual(ui.replace_all, false);

  if (process.platform === 'darwin' || process.platform === 'win32') {
    const upper = handleHookInput({ hook_event_name: 'PreToolUse', tool_name: 'Read', cwd: repo,
      tool_input: { file_path: path.join(repo, 'SRC/Config.js') } }, repo);
    assert.ok(upper?.hookSpecificOutput?.updatedInput?.file_path?.includes('.blinder_shadow'), 'case-variant path still masked');
  }
  ok('hook updatedInput keeps all fields; case-variant path masked');
}

// ── Round 3 ────────────────────────────────────────────────────────────────

// H1: a symlink planted in the masked copy is never followed by restore
{
  const repo = tmp();
  write(repo, 'package.json', '{"name":"x"}');
  write(repo, 'src/pay.js', `const k = "${SECRET}";\n`);
  await maskFiles(repo, { yes: true });
  const masked = path.join(repo, `maskedProject_${path.basename(repo)}`);
  const outside = path.join(tmp('blinder-out-'), 'id_rsa');
  fs.writeFileSync(outside, 'PRIVATE KEY MATERIAL\n');
  fs.symlinkSync(outside, path.join(masked, 'src/leaked.txt'));          // new path
  fs.rmSync(path.join(masked, 'src/pay.js'));
  fs.symlinkSync(outside, path.join(masked, 'src/pay.js'));              // replaces a tracked file
  await restoreFromMasked(repo, { yes: true });
  assert.ok(!fs.existsSync(path.join(repo, 'src/leaked.txt')), 'symlink target not copied in');
  assert.strictEqual(fs.readFileSync(path.join(repo, 'src/pay.js'), 'utf8'), `const k = "${SECRET}";\n`, 'tracked file untouched');
  assert.ok(fs.existsSync(masked), 'masked copy kept (unapplied symlinks)');
  ok('restore never follows symlinks planted in the masked copy');
}

// M1: structured key + regex on the same value → one finding (structured wins)
{
  const repo = tmp();
  write(repo, 'app/build.gradle', 'android { defaultConfig { } }\n');
  write(repo, 'app/src/main/AndroidManifest.xml', '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application>\n<meta-data android:name="com.google.android.geo.API_KEY" android:value="AIzaSyA1234567890abcdefghijklmnopqrstuv"/>\n</application></manifest>\n');
  const project = await detectProjectType(repo);
  const res = (await scanProject(repo, project.platforms, {})).filter(r => !r.isSensitiveFile);
  assert.strictEqual(res.length, 1, JSON.stringify(res.map(r => r.patternName)));
  assert.ok(res[0].patternName.startsWith('Structured '));
  ok('structured + regex duplicate collapsed to the structured finding');
}

// M2: custom nested / absolute maskOutput round-trips through restore
for (const out of ['out/masked_copy', path.join(tmp('blinder-abs-'), 'masked')]) {
  const repo = tmp();
  write(repo, 'package.json', '{"name":"x"}');
  write(repo, 'src/pay.js', `const k = "${SECRET}";\n`);
  await maskFiles(repo, { yes: true, maskOutput: out });
  const masked = path.resolve(repo, out);
  assert.ok(fs.existsSync(path.join(masked, 'src/pay.js')), `copy at ${masked}`);
  write(masked, 'src/pay.js', fs.readFileSync(path.join(masked, 'src/pay.js'), 'utf8') + '// edited\n');
  await restoreFromMasked(repo, { yes: true }); // auto-detect via the map's recorded maskDir
  assert.ok(fs.readFileSync(path.join(repo, 'src/pay.js'), 'utf8').endsWith('// edited\n'));
}
ok('nested and absolute maskOutput: copy placed correctly and restore auto-detects it');

// M5: Flutter empty launch args stay valid JSON; a user's own f.sh survives
{
  const { setupFlutterBridge } = await import('../src/utils/flutterBridge.js');
  const repo = tmp();
  write(repo, '.vscode/launch.json', '{"configurations":[{"name":"a","toolArgs": []},{"name":"b","toolArgs": ["-v"]}]}');
  write(repo, 'f.sh', '#!/bin/bash\necho mine\n');
  await setupFlutterBridge(repo);
  const cfg = JSON.parse(fs.readFileSync(path.join(repo, '.vscode/launch.json'), 'utf8'));
  assert.deepStrictEqual(cfg.configurations.map(c => c.toolArgs),
    [['--dart-define-from-file=.env'], ['--dart-define-from-file=.env', '-v']]);
  assert.strictEqual(fs.readFileSync(path.join(repo, 'f.sh'), 'utf8'), '#!/bin/bash\necho mine\n');
  ok('flutter bridge: empty toolArgs stays valid JSON, foreign f.sh untouched');
}

// M6: a C project with headers/plists is not iOS
{
  const repo = tmp();
  write(repo, 'include/lib.h', '#define X 1\n');
  write(repo, 'res/launchd.plist', '<plist/>\n');
  const project = await detectProjectType(repo);
  assert.ok(!project.platforms.some(p => p.id === 'ios'));
  ok('lone .h / .plist no longer detected as iOS');
}

// M6: rollback removes exactly the Info.plist entry postFix injected
{
  const repo = tmp();
  write(repo, 'App.xcodeproj/project.pbxproj', '//\n');
  const plist = '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>CFBundleName</key>\n\t<string>App</string>\n</dict>\n</plist>\n';
  write(repo, 'App/Info.plist', plist);
  write(repo, 'App/Pay.swift', `let k = "${SECRET}"\n`);
  const project = await detectProjectType(repo);
  await protectSecrets(repo, await scanProject(repo, project.platforms, {}),
    { mode: 'auto', yes: true, dryRun: false, platforms: project.platforms });
  assert.ok(fs.readFileSync(path.join(repo, 'App/Info.plist'), 'utf8').includes('<key>STRIPE_LIVE_SECRET_KEY</key>'));
  await performRollback(repo, { platforms: project.platforms });
  assert.strictEqual(fs.readFileSync(path.join(repo, 'App/Info.plist'), 'utf8'), plist);
  ok('iOS rollback restores Info.plist byte-for-byte');
}

// M7: Ruby standalone literal → ENV.fetch(..., "")
{
  const repo = tmp();
  write(repo, 'Gemfile', "source 'https://rubygems.org'\n");
  write(repo, 'app/pay.rb', `KEY = "${SECRET}"\n`);
  const project = await detectProjectType(repo);
  await protectSecrets(repo, await scanProject(repo, project.platforms, {}),
    { mode: 'auto', yes: true, dryRun: false, platforms: project.platforms });
  assert.strictEqual(fs.readFileSync(path.join(repo, 'app/pay.rb'), 'utf8'), 'KEY = ENV.fetch("STRIPE_LIVE_SECRET_KEY", "")\n');
  ok('ruby literal rewritten to ENV.fetch(..., "")');
}

// L4: hook denies a Read whose real target is .env (symlink bypass)
{
  const repo = tmp();
  write(repo, '.env', `K=${SECRET}\n`);
  fs.symlinkSync(path.join(repo, '.env'), path.join(repo, 'notes.txt'));
  const mapFile = hookMapPath(repo);
  fs.mkdirSync(path.dirname(mapFile), { recursive: true });
  fs.writeFileSync(mapFile, JSON.stringify({ version: '1.0', createdAt: '', projectRoot: repo, maskDir: '.blinder_shadow', mappings: {}, fileHashes: {}, allFiles: [] }));
  const d = handleHookInput({ hook_event_name: 'PreToolUse', tool_name: 'Read', cwd: repo,
    tool_input: { file_path: path.join(repo, 'notes.txt') } }, repo);
  assert.strictEqual(d?.hookSpecificOutput?.permissionDecision, 'deny');
  ok('hook denies Read through a symlink to .env');
}

// --from: .xcconfig detection-only, Blinder tokens ignored
{
  const { parseExternalReport } = await import('../src/detectors/externalReport.js');
  const repo = tmp();
  write(repo, 'App/Config.xcconfig', `STRIPE_KEY = ${SECRET}\n`);
  write(repo, 'App/Info.plist', '<string>__BLINDER_ENV_KAKAO_APP_KEY_2__</string>\n');
  write(repo, 'report.json', JSON.stringify([
    { RuleID: 'stripe', File: 'App/Config.xcconfig', StartLine: 1, Secret: SECRET },
    { RuleID: 'generic', File: 'App/Info.plist', StartLine: 1, Secret: '__BLINDER_ENV_KAKAO_APP_KEY_2__' }
  ]));
  const res = parseExternalReport(repo, path.join(repo, 'report.json'));
  assert.strictEqual(res.length, 1);
  assert.strictEqual(res[0].isFixable, false);
  ok('--from: xcconfig not fixable, Blinder tokens skipped');
}

console.log(`\nReview 2026-12 regression tests: ${passed} passed.`);
