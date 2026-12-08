# 📋 Command Reference

> 전체 명령어 가이드. 빠른 시작은 [README](../README.md)를 먼저 확인하세요.

## 전역 옵션

모든 명령 앞/뒤에 붙일 수 있습니다 (예: `blinder -p ./app blind -y`).

| 옵션 | 설명 |
|------|------|
| `-p, --path <path>` | 작업 대상 프로젝트 경로. 기본: 현재 디렉터리 |
| `--dry-run` | 파일을 수정하지 않고 미리보기 (`blind`, `mask`, `restore`, `rollback`). 리포트 파일·`.gitignore`도 쓰지 않음 |
| `-y, --yes` | 모든 프롬프트 자동 승인 (CI용) |
| `--platform <id>` | 자동 감지 대신 단일 플랫폼 강제 (`node`, `react`, `springboot`, `java`, `ios`, `android`, `flutter`, `ruby`, `common`). React 빌드 도구 별칭 `nextjs`/`next`/`vite`/`cra` → `react` |

종료 코드: `0` 성공 · `1` 오류 또는 `scan --ci`에서 시크릿 발견 · `2` `--platform`으로 지정한 플랫폼이 프로젝트에서 감지되지 않음.

환경 변수: `DEBUG=1` (오류 시 stack trace 출력), `BLINDER_REGRESSION_TIMEOUT=N` (회귀 테스트 타임아웃 초, 기본 600).

---

## 🟦 그룹 A: `blind` 워크플로 — 실행 가능 상태 유지

> 원본 소스코드를 직접 수정하여 시크릿을 `.env`로 분리. 분리 후에도 빌드/실행이 정상 동작하도록 빌드 시스템을 자동 연동.

### A-1. `blinder blind` — 시크릿 분리 + 자동 치환

시크릿 탐지 → `.env` 생성 → 소스코드를 환경변수 접근자로 자동 치환 → `.gitignore` 자동 갱신을 한 번에 수행. (`scan` + `protect` + `gitignore` 통합)

**인터랙티브 프롬프트** (순서대로 노출):
1. **주석 스캔 여부**: "주석 처리된 코드 안의 시크릿도 스캔할까요?" — 기본 `No`.
2. **커밋 확인**: "현재 변경 사항을 커밋하셨고 진행할 준비가 되셨나요?" — 안전 게이트.
3. **추가 제외 폴더**: 외부 SDK·벤더 라이브러리 등 콤마 구분 glob 패턴 (`**/ExtLib/**, **/Temp/**`). Enter로 건너뛰기.
4. **처리 방식 선택**: Auto-fix / Manual / Exit.

플래그:
- `-y, --yes`: 모든 프롬프트 자동 'yes' 처리. CI/CD 적합.
- `--dry-run`: 실제 수정 없이 변경 미리보기.
- `--from <report>`: 내장 스캐너 대신 **외부 스캐너 리포트**를 탐지 소스로 사용. Gitleaks JSON(`gitleaks dir . -r report.json`)과 TruffleHog v3 NDJSON(`trufflehog filesystem . -j > report.ndjson`)을 자동 판별. 각 항목은 워킹 트리와 대조해 검증되며(파일 없음·시크릿 불일치 항목은 건너뜀), 멀티라인 시크릿(개인키 등)은 리포트만 되고 auto-fix에서 제외됩니다.

```bash
# 탐지는 전용 스캐너, 수정은 Blinder
gitleaks dir . --report-path gitleaks.json
blinder blind --from gitleaks.json
```

> [!NOTE]
> **주석 시크릿 처리**: 옵트인 시 발견되더라도 auto-fix는 건너뜁니다 (이미 dead code → env 치환 무의미). 별도 `💬 Commented-out Secrets` 섹션으로 보고되며, 사용자가 수동으로 해당 라인을 삭제하도록 권고합니다.

> [!CAUTION]
> **원본 소스 직접 수정**: 소스 파일과 `build.gradle`, `Podfile`, `Info.plist` 등 빌드 핵심 파일이 변경됩니다 (iOS `.pbxproj`는 이후 `pod install` 때 Podfile 훅이 Run Script를 추가). 실행 전 반드시 **`git commit` 완료** 후 진행하세요. 시크릿이 0건이거나 처리 방식에서 Exit를 고르면 bridge 단계 없이 종료합니다.

---

### A-2. `blinder bridge` — 빌드 시스템 연동

`.env` 값을 각 플랫폼 빌드 시스템이 자동 인식하도록 설정. 플랫폼별 `setupBridge()` 호출.

- **Android**: `app/build.gradle(.kts)`에 `.env` → `BuildConfig` 로더 주입 + `manifestPlaceholders` 등록 + `buildFeatures.buildConfig` 활성화.
- **iOS (Native + Flutter)**: `Podfile`의 `post_install` 훅 자동 추가. `pod install` 시 'Blinder Env Loader' Run Script Phase 자동 구성 — 빌드된 Info.plist에 `.env` 키를 넣고 `__BLINDER_ENV_<VAR>__` 토큰을 실제 값으로 치환. (1.3.0 이하로 설치했다면 재실행해 스크립트 갱신)
- **Flutter**: VS Code/IntelliJ 실행 설정에 `--dart-define-from-file=.env` 자동 추가 + `f.sh` CLI 래퍼 생성. 이미 사용자가 만든 `f.sh`가 있으면 덮어쓰지 않고, rollback도 Blinder가 만든 `f.sh`만 삭제합니다.

> [!WARNING]
> **iOS Podfile 부재 시 (수동 설정 필수)**: `blinder-ios-setup.sh` 가이드 따라 Xcode `Build Phases`에 직접 등록. 'Based on dependency analysis' **체크 해제** + 'User Script Sandboxing' **NO** 설정 필수.

---

### A-3. `blinder rollback` — `blind` 원상 복구 (↔ A-1 대응)

`blind`/`protect`로 적용된 환경변수 접근자 치환을 취소하고 하드코딩된 원본 상태로 복원. `.blinder_protect.json` 메타데이터(여러 번 `blind`한 경우 전체 누적분)를 기반으로 정확한 위치 복원 + 각 플랫폼 bridge 해제. 이후 Blinder 생성 파일(`.env`, `.env.example`, `blinder_reports/`, `.gitignore` 블록) 삭제를 확인 후 진행.

- 일부 치환을 되돌리지 못하면(접근자가 수정됨·파일 없음) `.env`·`.blinder_protect.json`·`.gitignore` 블록을 **보존**합니다 — 원인 해결 후 다시 `rollback`.
- `.env`는 통째로 삭제되므로, `blind` 이전부터 쓰던 항목이 있었다면 삭제 확인 전에 백업하세요.

> [!IMPORTANT]
> `.blinder_protect.json` 손상/유실 시 정확한 위치 복원 불가 → 항상 `blind` 직후 `git commit` 권장.

---

## 🟩 그룹 B: AI 공유 워크플로

> AI에 코드를 노출할 때 시크릿만 가리는 두 가지 방식: **사본 방식**(`mask`/`restore` — 복붙 공유용, 실행 불가)과 **훅 방식**(`hook` — Claude Code용, 사본 없이 실시간 마스킹).

### B-1. `blinder mask` — 복붙 공유용 사본 생성 (실행 불가)

프로젝트 전체 또는 지정 하위 디렉토리를 복사하여 `maskedProject_<projectName>/` 생성. 모든 시크릿은 `__BLINDER_<환경변수명>__` 토큰으로 치환되며, 다음 항목은 사본에서 **완전 제외**:

- SSH/PGP/TLS 키, 인증서 (`*.pem`, `*.p12`, `id_rsa`, ...)
- 클라우드/패키지 매니저 자격증명 (`.aws/credentials`, `.npmrc`, `.kube/config`, ...)
- 빌드 산출물 (`*.apk`, `*.ipa`, `*.dSYM`, `xcuserdata/`, ...)
- 환경변수 변형 (`.env.local`, `.env.production`, ...)
- 백업/IDE 임시 파일 (`*.bak`, `.idea/workspace.xml`, ...)
- DB 덤프, 컴파일 산출물, 압축 파일

**인터랙티브 프롬프트** (순서대로 노출):
1. **마스킹할 하위 디렉토리**: Enter 시 전체 프로젝트, 또는 `src/features/login` 같은 경로 입력.
2. **추가 제외 폴더/파일**: 콤마 구분 glob 패턴 (`**/ExtLib/**, **/allatori/**`). 입력 시 해당 경로는 사본 복사 + 시크릿 스캔 모두에서 즉시 제외.
3. **주석 스캔 여부**: `blind`와 동일.

옵션:
- `-o, --output <dir>`: 마스킹 결과 폴더명. 기본 `.blinderSettings`의 `maskOutput`, 없으면 `maskedProject_<projectName>/`.
- `-y, --yes`: 모든 프롬프트 자동 처리 (전체 프로젝트 / 제외 없음 / 주석 미스캔).
- `--dry-run` (전역): 사본·맵을 만들지 않고 대상 파일 수·시크릿 수만 출력.

이전에 Blinder가 만든 사본 폴더가 있으면 지우기 전에 확인을 묻습니다 (`-y`면 자동 삭제). Blinder가 만들지 않은 같은 이름의 폴더는 건드리지 않고 중단합니다.

시크릿 매핑은 **사본 밖** — `<프로젝트 루트>/.blinder_maps/<사본폴더명>.json` 에 저장되어 `restore` 시 사용됩니다. `mask`는 실행 시 `.gitignore`에 `.blinder_maps/`를 자동 추가합니다. 사본 안에는 시크릿이 일절 남지 않으므로 사본 폴더를 통째로 AI에 공유해도 안전합니다.

사본에서 제외되는 것: 모든 위치의 `.env`/`.env.*`, 키·인증서(`*.key`, `*.p8`, `*.pem`, `*.p12`, `*.jks` 등), **모든 플랫폼이 민감 파일로 분류한 파일**(`google-services.json`, `GoogleService-Info.plist`, `firebase-adminsdk-*.json`, `keystore.properties`, `application-prod.yml`, `*.xcconfig` 등 — 각 플러그인의 `sensitiveFiles`), 심볼릭 링크(저장소 밖을 가리킬 수 있음), 빌드 산출물·테스트 폴더 등. `.blinderSettings`의 `ignorePaths`도 적용됩니다.

> [!CAUTION]
> ## 🚨 `mask` 결과물은 **실행 불가**합니다 🚨
> - ❌ **빌드/실행 절대 시도 금지** — 모든 시크릿 값이 `__BLINDER_*__` 토큰으로 치환되어 컴파일 에러 또는 런타임 NPE 발생
> - ❌ **마스킹된 사본을 실제 환경에 배포 금지**
> - ✅ **읽기 전용** — AI가 코드 구조/로직 파악, 리팩토링 제안, 버그 진단 등에 활용
> - ✅ **수정된 결과는 `blinder restore`로 원본 프로젝트에 다시 머지** (이때 시크릿이 자동 복원됨)

---

### B-2. `blinder restore` — AI 수정 결과 머지 (↔ B-1 대응)

AI가 마스킹된 사본에서 작업한 **모든 코드 변경 + 신규 파일**을 원본 프로젝트로 안전하게 가져옴. `__BLINDER_*__` 토큰은 자동으로 실제 시크릿 값으로 복원. import 누락 등의 정합성 자동 보정 포함. 복원 후 정리(cleanup)를 선택하면 사본 폴더와 해당 매핑 파일이 함께 삭제됩니다.

옵션:
- `-o, --output <dir>`: 사본 폴더. 생략 시 자동 탐색.
- `--diff`: 적용 전 파일별 diff 미리보기.
- `-y, --yes` / `--dry-run` (전역): 프롬프트 자동 승인 / 적용 없이 미리보기.

동작 규칙:
- 사본에 새로 생긴 파일이라도 **원본에 같은 경로의 파일이 있으면 덮어쓰지 않고 경고**만 합니다 (`.env`, `test/**`, `*.sh` 등 사본에서 제외됐던 파일 보호).
- 사본 안의 **심볼릭 링크는 따라가지 않고 적용하지 않습니다** (AI가 `.env`나 `~/.ssh`를 가리키는 링크를 만들어 원본으로 끌어오는 것을 차단).
- 하나라도 적용되지 않으면(쓰기 오류, 위 충돌, 심볼릭 링크) 사본 폴더와 매핑을 **삭제하지 않고 보존**합니다. 충돌 파일은 직접 병합한 뒤 사본에서 지우고 `restore`를 다시 실행하면 정리됩니다.

매핑 탐색 순서: ① `<프로젝트 루트>/.blinder_maps/<사본폴더명>.json` → ② (구버전 호환) 사본 안의 `.blinder_map.json`.

> [!WARNING]
> `.blinder_maps/` 의 매핑 파일이 변조/삭제되면 시크릿 복원 불가. `restore` 가 끝나기 전까지 삭제 금지.

---

### B-3. `blinder hook install` — Claude Code 실시간 마스킹 (사본 불필요)

사본을 만들지 않고, Claude Code가 **원본 리포에서** 작업하되 시크릿이 든 파일을 읽을 때만 마스킹된 내용을 보게 합니다.

동작 방식:
1. 프로젝트를 스캔해 시크릿 맵을 `.blinder_maps/_hook.json`에 저장.
2. `.claude/settings.json`에 PreToolUse 훅(matcher `Read|Edit|Write`, 명령 `blinder-hook`)과 Read deny 규칙(`.env`, `.env.*`, `.blinder_maps/**`)을 등록.
3. 이후 Claude Code가 시크릿 파일을 **Read** → `.blinder_shadow/`의 마스킹 사본으로 자동 리다이렉트 (`__BLINDER_*__` 토큰만 노출).
4. Claude Code가 토큰이 포함된 **Edit/Write** 실행 → 토큰을 실값으로 역치환해 원본에 정상 적용. 토큰이 새 파일에 쓰이면 그 파일도 맵에 자동 등록되어 이후 Read가 계속 마스킹됩니다.

전제 조건: `blinder`가 글로벌 설치되어 `blinder-hook`이 PATH에 있어야 하며, 훅은 **새 Claude Code 세션부터** 적용됩니다.

> [!WARNING]
> **한계 — Bash 경유 읽기는 가로채지 못합니다.** `cat`/`grep` 등 셸 명령으로 파일을 읽으면 마스킹되지 않습니다. 따라서 권장 순서는 **`blind` + `bridge`를 먼저** 실행해 소스에서 시크릿을 제거하고, 남는 파일(.env 등)은 deny 규칙으로 차단, hook은 그 위의 추가 방어층으로 쓰는 것입니다. 시크릿을 추가/변경했다면 `blinder hook install`을 다시 실행해 맵을 갱신하세요.

제거 방법: `.claude/settings.json`의 BLINDER 훅 항목·deny 규칙 삭제 + `.blinder_maps/_hook.json`, `.blinder_shadow/` 삭제.

---

## 🟨 그룹 C: 보조 명령

### C-1. `blinder scan` — 수동 스캔 (수정 없음)

시크릿 탐지 + 콘솔 보고 + `blinder_reports/scan_result_*.json` 저장(매치 원문 포함, `.gitignore` 자동 추가). 소스 코드 수정 없음.

> [!NOTE]
> `scan`은 간이 스캐너입니다. 정밀 탐지·CI 게이팅은 Gitleaks/TruffleHog 같은 전용 스캐너를 권장합니다 — Blinder의 코어는 탐지가 아니라 탐지 **이후**의 수정 자동화(`blind`+`bridge`)입니다.

- `--ci`: 시크릿 발견 시 비-0 종료 코드 → CI 파이프라인 차단.
- `-o <file>`: JSON 결과 출력.
- 기본: 테스트/예시로 보이는 매치(경로·라인에 `test`, `example`, `sample`, `mock`, `dummy` 등)도 **모두 보고**하고 `--ci` 판정에 포함합니다. 콘솔에는 `[TEST KEY]` / `[EXAMPLE]`로 표시됩니다.
- `--exclude-examples`: 위 매치를 보고·`--ci` 판정에서 제외하고 제외 건수만 출력. 테스트 픽스처 때문에 CI가 계속 실패할 때 사용 (휴리스틱이라 실제 키가 빠질 수 있음).
- `--include-examples`: 기본 동작과 같음 (기존 스크립트 호환용).
- `--scan-comments`: 주석 처리된 코드 안의 시크릿도 스캔. 결과는 `💬 Commented-out Secrets` 섹션으로 별도 분리되어 보고 (auto-fix 미수행).

**CI/CD 통합 예시:**

```yaml
# .github/workflows/blinder.yml
- name: Scan secrets
  run: npx -y github:YellowC-137/Blinder scan --ci
```

### C-2. `blinder gitignore` — `.gitignore` 자동 보강

감지된 플랫폼별 템플릿(.env, build/, *.jks, ...) + Blinder 생성 파일을 `.gitignore`에 추가. 각 섹션은 `# --- BLINDER <ID> ---` / `# --- BLINDER <ID> END ---` 마커로 감싸여, `rollback` 시 사용자가 직접 추가한 줄은 건드리지 않고 Blinder 블록만 정확히 제거됩니다.

### C-3. `blinder add_platform` — 신규 플랫폼 스캐폴더

대화형으로 플러그인 파일 1개(`.ts`) + `index.ts` 등록을 자동 생성. **Blinder 소스 체크아웃에서만** 동작합니다(설치본에서는 거부) — 저장소를 clone한 뒤 `npm run add-platform`. [아키텍처 가이드](./architecture.md) 참고.

### C-4. `blinder set_language <ko|en>` — CLI 표시 언어 변경

CLI 출력 언어를 한국어 / English로 전환. 설정은 `~/.blinder/config.json`에 저장되며 즉시 적용.

### C-5. `blinder help` — 도움말

모든 명령어 + 옵션 출력.
