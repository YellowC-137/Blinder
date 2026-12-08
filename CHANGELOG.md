# Changelog

본 프로젝트는 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) 형식을 따르며, [Semantic Versioning](https://semver.org/lang/ko/) 을 적용한다.

날짜는 KST 기준.

---

## [Unreleased]

### Changed
- **auto-fix 접근자에 원본 시크릿 fallback을 더 이상 넣지 않음** (전 플랫폼). 예: `(process.env.X || "sk_…")` → `(process.env.X || "")`. 이전에는 `blind` 후에도 시크릿이 소스·git에 남았고, 재실행 시 이중 래핑됨. 롤백은 `.blinder_protect.json`으로 기존과 동일하게 동작. `.env`가 없으면 값이 빈 문자열이 되므로 실행 환경에 `.env`/환경변수 주입 필요.
- iOS: Info.plist 값 치환을 `$(VAR)` → `__BLINDER_ENV_VAR__` 토큰으로 변경. Xcode가 정의되지 않은 `$(VAR)`를 빈 문자열로 확장해 원래 키가 비던 문제 수정. 브리지 Run Script가 빌드된 Info.plist의 토큰을 치환 (기존 설치 프로젝트는 `blinder bridge` 재실행 필요). 토큰은 재스캔 시 시크릿으로 잡지 않음.
- iOS: `.xcconfig` 정규식 매치도 탐지 전용 (구조화 키 정책과 통일 — build setting이 Info.plist로 이어지지 않으면 런타임 주입 불가).
- **React: `.env` 키에 번들러 접두사 부여** (CRA `REACT_APP_`, Vite `VITE_`, Next.js 클라이언트 `NEXT_PUBLIC_`). 이전에는 소스만 접두사 변수를 읽고 `.env`에는 접두사 없는 키를 써서 값이 전달되지 않았음 (fallback 제거 후 항상 빈 값). 이미 접두사가 있는 이름은 중복 부여하지 않음.
- `mask`: 모든 플랫폼의 `sensitiveFiles`(google-services.json, GoogleService-Info.plist, firebase-adminsdk-*.json, keystore.properties 등)를 사본에서 제외.
- `scan`: 테스트/예시로 보이는 매치는 기본적으로 모두 보고·`--ci` 판정에 포함 (휴리스틱이 실제 키를 숨기지 않도록). 신규 `--exclude-examples`로 제외 가능(제외 건수 출력). 아무 효과가 없던 `--include-examples`는 기본 동작과 같은 호환용 옵션으로 유지.
- Ruby: 단일행 리터럴을 `ENV["X"]` 대신 `ENV.fetch("X", "")`로 치환 (미설정 시 nil 방지, 다른 플랫폼과 동일한 빈 문자열 계약).
- iOS 감지: 단독 `.h`/`.plist`로는 iOS로 판정하지 않음 (C/C++·JNI·Node 네이티브 모듈 오탐). `.xcodeproj`/`.xcworkspace` 디렉터리 감지가 원래 동작하지 않던 문제(fast-glob 파일 전용 기본값)도 수정.
- CI: `develop` 브랜치 push/PR에서도 실행, node/react 빌드 회귀 포함.
- Flutter: `String.fromEnvironment` 를 `const` 로 생성 (const 호출에서만 동작 보장).
- `add_platform`은 소스 체크아웃에서만 실행 (설치본에서 실행 시 이후 모든 명령이 깨지던 문제 차단).
- 문서: `CONTRIBUTING.md`를 설정·테스트·PR 규칙 중심으로 축소(971 → ~100줄), 플랫폼 플러그인 가이드는 `docs/architecture.md`로 일원화, `test/regression/README.md`는 CONTRIBUTING에 통합. 전역 옵션·실제 접근자·스캔 확장자 반영.

### Fixed
- `mask`: 하위 폴더의 `.env`, 키 파일(`*.key`, `*.p8`, `*.provisionprofile`), 플랫폼 민감 파일, 저장소 밖을 가리키는 심볼릭 링크가 사본에 원문 복사되던 문제. 민감 파일 경고가 맵에 `undefined` 항목으로 기록되던 문제. `mask` 단독 실행 시 `.gitignore`에 `.blinder_maps/`가 추가되지 않던 문제.
- `hook`: `updatedInput`이 변경 필드만 반환해 Edit/Write의 `file_path`가 사라지던 문제 (Claude Code는 입력 전체를 대체). 대소문자가 다른 경로·심볼릭 링크로 마스킹을 우회하던 문제.
- `blind` 재실행 시 `.blinder_protect.json`을 덮어써 이전 실행분이 롤백되지 않던 문제 (이제 병합).
- ObjC `#define K @"…"` 시크릿 미탐지 (공통 `#` 주석 규칙 + AST `preproc_arg` 처리).
- 저장소 상위 폴더 이름(`test`, `demo` 등)으로 탐지 결과가 LOW/예시로 강등되던 문제.
- Android 브리지 (AGP 9.1 Groovy/KTS 실빌드로 검증): Groovy `buildConfigField`가 Project에서 해석돼 sync 실패, KTS가 존재하지 않는 `com.android.build.api.variant.VariantDimension`을 참조(→ `dsl`), KTS 값 `trim` 누락, 브리지가 `plugins {}` 앞에 삽입돼 표준 프로젝트에서 문법 오류, 값의 `"`/`\` 미이스케이프.
- `blind`: 기존 `.env`에 같은 이름·다른 값의 키가 있으면 새 시크릿을 기록하지 않고 소스를 기존 값에 연결하던 문제 → `_2`, `_3` 접미사로 분리.
- `rollback`: 부분 롤백으로 `.env`를 보존할 때도 `.gitignore` 블록을 지우던 문제. iOS `postFix`가 Info.plist에 넣은 키가 롤백 후에도 남던 문제 (주입 항목에 `<!-- Blinder -->` 표시 후 정확히 제거).
- **`restore`가 마스킹 사본 안의 심볼릭 링크를 따라가** 링크 대상(`.env`, `~/.ssh/*` 등)을 원본 저장소에 평문으로 복사하던 문제 → 링크는 따라가지 않고 미적용 처리.
- 구조화 파서와 정규식이 같은 값을 동시에 잡아 결과·`.env` 키가 중복되던 문제 (구조화 결과 우선).
- 커스텀 `maskOutput`: `restore`가 `.blinderSettings`의 `maskOutput`을 무시, 하위 경로(`-o out/masked`) 사본을 자동 탐지 못함, 절대경로가 저장소 아래로 생성되던 문제.
- `blind`: 시크릿 0건이거나 Exit 선택 시에도 "보호 활성화" 출력 후 bridge가 빌드 파일을 수정하던 문제.
- Flutter bridge: 빈 `"toolArgs": []`에 후행 쉼표가 생겨 launch.json이 깨지던 문제, 사용자 `f.sh`를 덮어쓰고 롤백 시 삭제하던 문제.
- `hook`: `.env`를 가리키는 심볼릭 링크로 Read deny 규칙을 우회하던 문제, 동시 Edit/Write가 같은 임시 맵 파일을 쓰던 문제.
- `blind --from`: `.xcconfig`가 치환되던 문제, Blinder 토큰을 시크릿으로 받던 문제, `..foo` 같은 정상 경로를 저장소 밖으로 오판하던 문제. 소스에 섞여 있던 NUL 바이트 제거.
- Android 브리지 teardown이 setup과 같은 glob 사용 (중첩 모듈 잔존 해결). AST 검증 후 syntax tree 해제(WASM 메모리). 오류 경로(mask 경로 없음, restore 맵 없음, add_platform 실패) 종료 코드 1.
- `restore`: 사본에서 제외됐던 원본 파일을 "추가 파일"로 덮어쓰던 문제, 추가 파일의 토큰 미복원, 적용 실패·충돌 시에도 사본·맵을 삭제하던 문제.
- `mask`가 `.blinderSettings`의 `ignorePaths`를 무시하던 문제.
- `--dry-run`에서도 `blinder_reports/`(평문 시크릿) 생성 및 `.gitignore` 수정하던 문제. 주석 시크릿 라인이 콘솔에 원문 출력되던 문제.
- AST: 언어별 Parser 인스턴스 분리 (동시 스캔 시 언어 전환 경합 제거). XML 주석 범위 조회를 이진 탐색으로 변경.
- Flutter teardown: `--dart-define` 인자 제거 정규식에 이스케이프 적용.
- restore: `Dirent.parentPath` 미지원 Node 버전 호환. React 감지 시 devDependencies/peerDependencies도 확인.
- `add_platform`: 경로에 공백·비ASCII 문자가 있을 때 소스 루트 계산 오류 (`fileURLToPath` 사용). CLI `--version` 1.3.0 반영.

---

## [1.3.0] - 2026-08-03

Claude Code 실시간 마스킹(hook)과 외부 스캐너 연동 릴리스.

### Added
- **`blinder hook install`**: Claude Code PreToolUse 훅 기반 실시간 마스킹. 사본 없이 원본 리포에서 작업하되, 시크릿 파일 Read는 `.blinder_shadow/`의 마스킹 사본으로 자동 리다이렉트되고, `__BLINDER_*__` 토큰이 포함된 Edit/Write는 실값으로 자동 역치환되어 원본에 적용. 전용 경량 실행 엔트리 `blinder-hook` 신설(전체 CLI 임포트 그래프 우회, Read당 ~50ms). `.claude/settings.json` 훅·deny 규칙 멱등 등록, `.gitignore` BLINDER HOOK 블록 자동 추가.
- **`blinder blind --from <report>`**: 외부 스캐너 리포트(Gitleaks JSON / TruffleHog v3 NDJSON 자동 판별)를 탐지 소스로 사용 — 탐지는 전용 스캐너에 맡기고 Blinder는 수정만 담당. 각 항목은 워킹 트리와 대조 검증(파일 없음·시크릿 불일치·프로젝트 밖 경로는 스킵 후 건수 보고), 라인 불일치 자동 재배치, 멀티라인 시크릿(개인키 등)은 리포트만 하고 auto-fix 제외.

### Changed
- **문서 리포지셔닝**: blind+bridge(하드코딩 시크릿 → `.env` + 플랫폼 빌드 연동 자동 배선)를 코어 스토리로, mask는 복붙 공유용 보조 워크플로로 재정의. README에 "스캐너와의 관계"·"어떤 워크플로를 쓸까?" 섹션 신설, `scan`은 간이 스캐너로 명시(정밀 게이팅은 Gitleaks/TruffleHog 권장).

### Security
- **훅 fail-closed 보강**: 맵 파일이 손상되었거나 JSON은 유효하지만 형태가 잘못된 경우(찢어진 쓰기 등), 그리고 훅 내부 예외 발생 시 해당 도구 호출을 deny 하여 원본 시크릿 노출을 차단. 맵 쓰기는 temp→rename 원자적 교체로 동시 실행 경합 제거. 토큰이 새 파일에 쓰이면 해당 파일을 맵에 자동 등록해 Read→Write→Read 우회 누출 차단.

---

## [1.2.1] - 2026-06-17

github 설치 복구 패치.

### Fixed
- **github 설치 빌드 실패**: `prepare: tsc` 가 npm git-dep 준비 샌드박스에서 `tsc: command not found` 로 깨져 `npm install -g github:YellowC-137/Blinder` 가 빌드 단계에서 실패하던 문제. 컴파일러를 PATH 비의존 경로(`node node_modules/typescript/bin/tsc`)로 호출하도록 수정. (v1.2.0 에서 추가된 `prepare` 빌드 훅이 실제로 동작하도록 보완.)

---

## [1.2.0] - 2026-06-17

시크릿 탐지 커버리지 확대 + 배포/마스킹 안전성 수정.

### Added
- 시크릿 탐지 패턴 추가:
  - **JWT** (`eyJ….eyJ….…` 3-part 토큰)
  - **AWS 세션 토큰** (`ASIA` prefix, STS/AssumeRole 임시 자격증명)
  - **MongoDB Atlas SRV** (`mongodb+srv://` — 기존 `mongodb://` 정규식이 놓치던 형식)
  - **GCP 서비스 계정 JSON** (`"type":"service_account"` 마커)
- `blinder mask --dry-run`: 디스크를 수정하지 않고 마스킹 대상·시크릿 종류 미리보기.

### Removed
- 저장소에 추적되던 정크 71개 untrack (`scratch/`, `test_verification/`, `Kapture.gif`). 작업 트리 파일은 보존, `.gitignore`에 패턴 추가.

### Fixed
- **npm 배포 시 컴파일 산출물 누락**: `bin`이 `dist/bin/blinder.js`를 가리키나 `dist/`가 `files`에 없고 빌드 훅도 없어 설치가 깨지던 문제. `prepare: tsc` 추가 + `files`에 `dist/` 포함, 불필요한 raw `bin/`·`src/` 제거.
- **`mask --dry-run`이 실제로 기록**: `performMasking`이 `dryRun`을 무시하고 마스킹 디렉터리·맵 파일을 쓰던 문제. 모든 디스크 쓰기를 가드, 미리보기만 반환.
- **`.env` 시크릿 값 잘림**: 값 파생 시 `=`/`:` 로 split 하던 로직이 base64(`=` 패딩) 시크릿(AWS Secret, 암호 salt/IV)과 콜론 포함 패스워드를 truncate 하여 `.env`에 오염된 값을 쓰던 문제. 스캐너가 이미 순수 값을 추출하므로 verbatim 사용.
- CLI `--version`이 `1.0.0`으로 표시되던 불일치 수정.

---

## [1.1.0] - 2026-06-11

TypeScript 마이그레이션 + 대규모 보안 / 구조 / 운영 개선. v1.0.0 이후 변경 전체 포함 (2026-04-30 개선분은 아래 요약).

### Security
- **시크릿 매핑 파일 위치 이동** — 마스킹 사본 내부 `.blinder_map.json` → 프로젝트 루트 `.blinder_maps/<사본폴더명>.json`. 사본 폴더를 통째로 AI에 공유해도 시크릿 유출 없음. 구버전 레이아웃은 `restore` 가 계속 인식.
- `restore` cleanup 시 매핑 파일 자동 삭제 — 사본 제거 후 시크릿 잔존(orphan map) 방지.
- `performMasking` 경로 탈출 방어 — `..` / 절대경로 항목은 사본 복사에서 제외.

### Added
- `.gitignore` Blinder 블록에 `# --- BLINDER <ID> END ---` 종료 마커 — `rollback` 이 사용자 라인을 건드리지 않고 Blinder 블록만 정밀 제거.
- `test/fix_review_test.js` — parseEnv / cleanGitignore / regexGuard / 맵 위치 / findMaskedDirectory 회귀 테스트 23종.
- `.github/dependabot.yml` — `web-tree-sitter` ≥0.26 ignore (tree-sitter-wasms dylink 비호환).

### Changed
- **전체 코드베이스 TypeScript(strict) 마이그레이션** — NodeNext ESM, tsx 로더 기반 테스트.
- `web-tree-sitter` 0.25.10 으로 업그레이드/고정 — named export(`Parser`/`Language`) API 대응. 0.26+ 은 모든 언어 wasm 로드가 실패하므로 차단.
- `add_platform` 스캐폴더가 `.ts` 플러그인 생성 + `index.ts` 등록.
- 문서 전면 갱신 — README(ko/en), docs/*, CONTRIBUTING: 맵 위치 / 토큰 포맷 / Node 20.12+ / TS 기준 반영.

### Fixed
- `package.json` 에 `p-limit` 의존성 누락 — 신규 설치 시 `blinder` 실행 불가 + CI 전 매트릭스 실패 원인.
- `cleanGitignore` 가 BLINDER 블록 뒤 사용자 `.gitignore` 내용을 파일 끝까지 삭제하던 버그.
- 사용자 정의 패턴 RegExp 인스턴스에 `g` 플래그 미강제 → `matchAll` TypeError 로 해당 파일 스캔이 통째로 스킵되던 문제 (시크릿 미탐).
- `parseEnv` 1글자 따옴표 값(`"` / `'`) 오파싱.
- 대용량 파일 EOL 감지 — 문자열 내 `\r` 을 CRLF 로 오인해 AST 오프셋이 틀어지던 문제.

---

### 2026-04-30 개선분 (요약, 1.1.0에 포함)
- **Security**: `customPatterns` ReDoS 가드(`regexGuard`, 정적 분석 + 50ms self-test), iOS Run Script의 PlistBuddy 인자 escape + 키 형식 검증, `.blinderSettings` 스키마 검증.
- **Changed**: scanner를 `scannerHelpers`/`structuredScanner`로 분할, `matchAll` 전환으로 전역 `lastIndex` 경합 제거, React 플러그인 상태를 저장소별 `Map`으로 격리, `engines.node` `>=20.12.0`.
- **Added**: CI(Node 20/22 + 시크릿 누출 가드), Dependabot, `SECURITY.md`·`CHANGELOG.md`·이슈/PR 템플릿, 회귀 테스트 타임아웃(`BLINDER_REGRESSION_TIMEOUT`).

---

## [1.0.0] - 초기 릴리스

기본 시크릿 탐지 / blind / mask / restore 워크플로. 플랫폼 플러그인: ios, android, flutter, react, node, java, springboot, ruby, common.

[Unreleased]: https://github.com/YellowC-137/Blinder/compare/v1.3.0...HEAD
[1.3.0]: https://github.com/YellowC-137/Blinder/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/YellowC-137/Blinder/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/YellowC-137/Blinder/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/YellowC-137/Blinder/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/YellowC-137/Blinder/releases/tag/v1.0.0
