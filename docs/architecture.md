# 🔌 아키텍처 & 신규 플랫폼 추가 가이드

코어 엔진은 언어 규칙을 모릅니다. 각 언어/프레임워크는 **플러그인 1개 = 파일 1개**로 표현되고, 플러그인이 감지·스캔 대상·치환 방식·빌드 연동을 알려줍니다. 개발 환경·테스트·PR 규칙은 [CONTRIBUTING.md](../CONTRIBUTING.md).

---

## 전체 흐름

```text
scan     detectors/scanner.ts      플랫폼 확장자 파일 → 정규식(patterns.ts) → AST 검증(ast/) → 중복 제거
         detectors/parsers/*       Info.plist / AndroidManifest / .properties 는 키 단위 파싱
blind    commands/protect.ts       .env 작성 → services/protectionService.applyAutoFixes() → .blinder_protect.json 누적
bridge   platform.setupBridge()    .env 를 빌드 시스템에 연결 (Gradle / Xcode Run Script / dart-define)
rollback services/rollbackService  .blinder_protect.json 의 injectedText → replacedText 역치환 + teardownBridge()
mask     services/maskingService   AI 공유용 사본 생성, 시크릿 → __BLINDER_<VAR>__, 맵은 .blinder_maps/
restore  commands/restore.ts       사본 변경분을 원본에 머지하며 토큰 → 원문 복원
hook     services/hookExec.ts      Claude Code Read/Edit/Write 를 .blinder_shadow/ 마스킹 사본으로 중계
```

---

## 플러그인이 하는 일

| 책임 | 속성/메서드 |
|---|---|
| 이 프로젝트가 내 플랫폼인가? | `detect(repoPath)` |
| 어떤 확장자를 스캔하나? | `commonExtensions` |
| 시크릿을 무엇으로 치환하나? | `getAutoFixReplacement(match, envVarName, ext)` |
| (선택) `.env`를 빌드 시스템에 어떻게 연결하나? | `setupBridge` / `teardownBridge` |
| (선택) 단순 치환으로 안 되는 경우 | `applyAdvancedFix(context)` |

플러그인 파일 작성 → `src/platforms/index.ts` 등록이 전부입니다. (TypeScript strict)

---

## 가장 빠른 길: 스캐폴더

**소스 체크아웃에서만** 동작합니다 (설치본에서는 거부). 생성 파일이 `src/`에 쓰이기 때문입니다.

```bash
npm run add-platform          # = node --import tsx bin/blinder.ts add_platform
```

| 입력 | 의미 | 예시 |
|---|---|---|
| Platform ID | 내부 식별자 + 파일명 (`^[a-z][a-z0-9_]*$`) | `django` |
| 표시명 | 사용자에게 보이는 이름 | `Django` |
| Category | `backend` / `frontend` / `mobile` / 직접 입력 | `backend` |
| 스캔 확장자 | 콤마 구분, 첫 항목이 접근자 결정 | `.py,.html` |
| 감지 파일 | `detect()` 마커 (repo 루트 기준) | `manage.py` |

1. `src/platforms/<category>/<id>.ts` 생성. 첫 확장자로 접근자 선택:

   | 첫 확장자 | 생성되는 접근자 |
   |---|---|
   | `.py` | `os.environ.get("VAR")` |
   | `.rb` | `ENV["VAR"]` |
   | `.java` / `.kt` | `System.getenv("VAR")` |
   | `.go` | `os.Getenv("VAR")` |
   | `.rs` | `std::env::var("VAR").unwrap_or_default()` |
   | `.php` | `getenv('VAR')` |
   | 그 외 | `process.env.VAR` |

2. `src/platforms/index.ts`에 import + 배열 항목 자동 추가 (import 경로는 NodeNext 규칙상 `.js`).

> [!NOTE]
> `category` 타입은 `'backend' | 'frontend' | 'mobile' | 'core'` 입니다. 직접 입력한 카테고리는 폴더명으로만 쓰고, 생성 파일의 `category` 값은 네 값 중 하나로 고쳐야 `tsc`를 통과합니다.

---

## 최소 템플릿 (직접 작성)

```typescript
// src/platforms/backend/python.ts
import fs from 'fs';
import path from 'path';
import { definePlatform } from '../definePlatform.js';

export default definePlatform({
  id: 'python',
  name: 'Python',
  category: 'backend',
  detect: async (repoPath) => fs.existsSync(path.join(repoPath, 'requirements.txt')),
  commonExtensions: ['.py'],
  // 원본 시크릿을 fallback 으로 넣지 말 것 — 소스·git 에 그대로 남는다.
  getAutoFixReplacement: (_match, envVarName) => `os.environ.get("${envVarName}", "")`
});
```

`src/platforms/index.ts` 등록 — **순서 = 감지 우선순위** (구체적인 플랫폼이 먼저):

```typescript
import python from './backend/python.js';

export const platforms: Platform[] = [
  common, ios, android, flutter, ruby, react, node, springboot, java,
  python
];
```

`definePlatform()`은 필수 필드(`id`, `name`, `detect`, 비어있지 않은 `commonExtensions`)를 로드 시 검증하고, `sensitiveFiles`/`ignorePaths`(빈 배열)·`commentRegex`(`/^\s*(\/\/|\/\*|\*|#)/`) 기본값을 채웁니다.

---

## PlatformConfig 인터페이스 (`src/platforms/types.ts`)

| 속성/메서드 | 타입 | 필수 | 설명 |
|:---|:---|:---:|:---|
| `id` | `string` | ✅ | 고유 식별자 (`--platform <id>`로도 사용) |
| `name` | `string` | ✅ | 표시명 |
| `category` | `'backend' \| 'frontend' \| 'mobile' \| 'core'` | ✅ | 분류 |
| `detect(repoPath)` | `Promise<boolean>` | ✅ | 프로젝트 유형 판별 |
| `commonExtensions` | `string[]` | ✅ | 스캔 대상 확장자 |
| `sensitiveFiles` | `{ glob, severity, reason }[]` | | 내용과 무관하게 항상 경고할 파일 |
| `commentRegex` | `RegExp` | | 주석 행 판별 (C 전처리 지시문 `#define` 등은 코어가 제외) |
| `ignorePaths` | `string[]` | | 스캔 제외 glob |
| `getGitignoreTemplate()` | `string` | | `.gitignore`에 추가할 블록 |
| `getAutoFixReplacement(match, envVarName, ext)` | `string` | | 환경변수 접근자 (Stage 2) |
| `envVarNameFor(envVarName, { repoPath, relPath, absPath })` | `string` | | `.env`에 기록할 최종 키 이름. 접근자가 읽는 이름과 같아야 함 (예: React `VITE_`/`REACT_APP_`/`NEXT_PUBLIC_` 접두사) |
| `applyAdvancedFix(context)` | `Promise<{ handled, lineContent?, injectedText?, replacedText? }>` | | 복잡 변환 (Stage 1) |
| `preFix(context)` / `postFix(context)` | `Promise<void>` | | 파일 단위 전/후 훅 |
| `setupBridge(repoPath)` / `teardownBridge(repoPath)` | `Promise<void>` | | 빌드 시스템 연동 / 해제 |

### 라이프사이클 (`services/protectionService.ts` `applyAutoFixes()`)

```text
for each file:
  preFix(context)
  for each secret:
    applyAdvancedFix(context)        ← Stage 1. { handled: true } 이면 Stage 2 생략
    getAutoFixReplacement(...)       ← Stage 2. 문자열 리터럴 전체를 접근자로 교체
  postFix(context)
→ 각 치환은 { file, envVarName, injectedText, replacedText } 로 기록 → rollback 이 역치환
```

`applyAdvancedFix` 예: Obj-C `NSString *const FOO = @"..."`는 C 상수 초기화에 런타임 호출을 쓸 수 없어 `#define` 매크로로 바꿔야 합니다 (`mobile/ios.ts`).

---

## 구조화 설정 파일 (Info.plist / AndroidManifest / .properties / .xcconfig)

원문 문자열을 매칭하지 말고, 스캐너의 전용 파서(`src/detectors/parsers/*`)와 `src/protectors/keyClassifier.ts` 화이트리스트를 거칩니다. **기본 정책은 거부** — 화이트리스트 밖의 키는 탐지·경고만 하고 치환하지 않습니다. 새 형식은 파서 추가, 안전한 키는 classifier 규칙 추가로 확장합니다. 정책 표는 [platforms.md](./platforms.md#구조화-파일-자동치환-정책).

---

## 빌드 브리지 (컴파일 언어)

치환된 코드가 빌드 시 값을 받아야 하면 `setupBridge()`를 **멱등**하게(마커 확인 후 1회만 주입) 구현하고, `rollback`이 완전히 되돌리도록 `teardownBridge()`를 짝으로 작성합니다.

| 참고 구현 | 방식 |
|---|---|
| `mobile/android.ts` + `utils/androidBridge.ts` | `app/build.gradle(.kts)`에 `.env` → `buildConfigField`/`manifestPlaceholders` 로더 주입 |
| `mobile/ios.ts` + `utils/iosBridge.ts` | Podfile `post_install` 훅 → Xcode Run Script가 빌드된 Info.plist에 값 주입 + `__BLINDER_ENV_*__` 토큰 치환 |
| `mobile/flutter.ts` + `utils/flutterBridge.ts` | IDE 실행 설정 + `f.sh` 래퍼에 `--dart-define-from-file=.env` |

---

## 검증

```bash
npx tsc --noEmit
npm test
node --import tsx -e "import('./src/platforms/index.ts').then(m => console.log(m.platforms.map(p => p.id)))"
node --import tsx bin/blinder.ts --path /your/project scan                  # 감지 + 탐지 결과
node --import tsx bin/blinder.ts --path /your/project --dry-run -y blind    # 치환 미리보기 (파일 미변경)
```

---

## 자주 만나는 함정

| 증상 | 해결 |
|---|---|
| `Platform plugin must have an "id" property.` | 필수 필드(`id`/`name`/`detect`/`commonExtensions`) 채우기 |
| 파일은 생성됐는데 동작 안 함 | `index.ts`에 import + 배열 등록 누락 |
| `Detected platforms`에 안 나타남 | `detect()`가 false. 마커 파일은 **repo 루트** 기준 |
| 주석 안 시크릿까지 치환 | `commentRegex` 오버라이드 |
| `blind` 후 빌드 깨짐 | `setupBridge()` 구현 필요 |
| `rollback` 후 bridge 잔존 | `teardownBridge()` 짝 작성 |
| 접근자에 원본 값이 남음 | fallback 에 `match`를 넣지 말 것 (빈 문자열 사용) |
| 명백한 비시크릿 오탐 | placeholder 목록 추가 또는 정규식 강화 + `test/pattern_test.js` negative 케이스 |
