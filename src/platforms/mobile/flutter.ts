import fs from 'fs';
import path from 'path';
import { setupFlutterBridge, FLUTTER_WRAPPER_MARKER } from '../../utils/flutterBridge.js';
import { definePlatform } from '../definePlatform.js';
import { escapeRegExp } from '../../utils/regexGuard.js';

export default definePlatform({
  id: 'flutter',
  name: 'Flutter',
  category: 'mobile',

  detect: async (repoPath: string): Promise<boolean> => {
    return fs.existsSync(path.join(repoPath, 'pubspec.yaml'));
  },

  commonExtensions: ['.dart', '.yaml'],

  sensitiveFiles: [
    { glob: '**/generated_plugin_registrant.dart', severity: 'MEDIUM', reason: '내부 경로가 노출될 수 있는 자동 생성 파일' },
    { glob: '**/.flutter-plugins', severity: 'LOW', reason: 'Flutter 자동생성 (로컬 플러그인 경로 노출)' },
    { glob: '**/.flutter-plugins-dependencies', severity: 'LOW', reason: 'Flutter 자동생성 (의존성 경로 노출)' },
    { glob: '**/firebase_app_id_file.json', severity: 'CRITICAL', reason: 'FlutterFire CLI 생성 Firebase App ID' },
    { glob: '**/firebase_options.dart', severity: 'HIGH', reason: 'FlutterFire 옵션 (Firebase API 키 하드코딩)' },
    { glob: '**/.firebaserc', severity: 'MEDIUM', reason: 'Firebase 프로젝트 바인딩 (프로젝트 ID 노출)' },
    { glob: '**/firebase.json', severity: 'MEDIUM', reason: 'Firebase 프로젝트 설정' }
  ],

  commentRegex: /^\s*(\/\/|\/\*|\*)/,

  ignorePaths: [
    '**/.dart_tool/**', 
    '**/.pub-cache/**', 
    '**/build/**',
    '**/generated_plugin_registrant.dart'
  ],

  getGitignoreTemplate: (): string => `
# Flutter
.dart_tool/
.flutter-plugins
.flutter-plugins-dependencies
.packages
.pub-cache/
.pub/
/build/

# Flutter Generated (보안지침 §2)
**/generated_plugin_registrant.dart
`,

  getAutoFixReplacement: (_match: string, envVarName: string, ext: string): string => {
    if (ext === '.dart') {
        // Only guaranteed to work when invoked as const (Dart docs).
        return `const String.fromEnvironment('${envVarName}')`;
    }
    return `process.env.${envVarName}`;
  },

  setupBridge: async (repoPath: string): Promise<void> => {
    await setupFlutterBridge(repoPath);
  },

  teardownBridge: async (repoPath: string): Promise<void> => {
    // 1. Remove Flutter CLI wrapper
    const wrapperPath = path.join(repoPath, 'f.sh');
    // Only delete the wrapper Blinder generated — a user's own f.sh stays.
    if (fs.existsSync(wrapperPath) && fs.readFileSync(wrapperPath, 'utf8').includes(FLUTTER_WRAPPER_MARKER)) {
        fs.unlinkSync(wrapperPath);
    }

    // 2. Remove IDE launch configs
    const defineArg = '--dart-define-from-file=.env';
    const escapedArg = escapeRegExp(defineArg);
    
    // VS Code
    const launchJsonPath = path.join(repoPath, '.vscode', 'launch.json');
    if (fs.existsSync(launchJsonPath)) {
        try {
            let content = fs.readFileSync(launchJsonPath, 'utf8');
            if (content.includes(defineArg)) {
                content = content.replace(new RegExp(`"${escapedArg}",\\s*`, 'g'), '');
                content = content.replace(new RegExp(`,\\s*"${escapedArg}"`, 'g'), '');
                content = content.replace(new RegExp(`"${escapedArg}"`, 'g'), '');
                fs.writeFileSync(launchJsonPath, content);
            }
        } catch (err) {
          // Log VS Code config cleanup errors
          const logger = (await import('../../utils/logger.js')).default;
          logger.debug(`VS Code launch.json cleanup failed: ${(err as Error).message}`);
        }
    }

    // IntelliJ / Android Studio
    const ideaDir = path.join(repoPath, '.idea', 'runConfigurations');
    if (fs.existsSync(ideaDir)) {
        const files = fs.readdirSync(ideaDir).filter((f: string) => f.endsWith('.xml'));
        for (const file of files) {
            const absPath = path.join(ideaDir, file);
            let content = fs.readFileSync(absPath, 'utf8');
            if (content.includes(defineArg)) {
                content = content.replace(new RegExp(`\\s*${escapedArg}`, 'g'), '');
                fs.writeFileSync(absPath, content);
            }
        }
    }
  }
});
