# 🔧 플랫폼별 상세 가이드

> `blind` 워크플로의 Auto-fix 예시 + 플랫폼별 유의사항 + 구조화 파일 정책.

---

## Auto-fix 변환 예시

| 플랫폼 | Before (Hardcoded) | After (Blinder Auto-fix) |
| :--- | :--- | :--- |
| **Flutter (Dart)** | `"AIza...123"` | `const String.fromEnvironment('GOOGLE_API_KEY')` |
| **Android (Kotlin/Java)** | `"sk_live...456"` | `BuildConfig.STRIPE_LIVE_SECRET_KEY` |
| **iOS (Swift)** | `"glpat...789"` | `(Bundle.main.object(forInfoDictionaryKey: "GITLAB_TOKEN") as? String ?? "")` |
| **iOS (Obj-C)** | `NSString *const API_URL = @"..."` | `#define API_URL ((NSString *)[[NSBundle mainBundle] objectForInfoDictionaryKey:@"API_URL"])` |
| **iOS (Info.plist)** | `<string>abc123</string>` | `<string>__BLINDER_ENV_KAKAO_APP_KEY__</string>` (빌드 시 bridge가 치환) |
| **Node.js** | `const KEY = "sk-..."` | `const KEY = (process.env.OPENAI_API_KEY \|\| "")` |
| **React (CRA)** | `apiKey: "AIza..."` | `apiKey: (process.env.REACT_APP_FIREBASE_API_KEY \|\| "")` — `.env` 키도 `REACT_APP_FIREBASE_API_KEY` |
| **React (Vite)** | `apiKey: "AIza..."` | `apiKey: (import.meta.env.VITE_FIREBASE_API_KEY \|\| "")` |
| **React (Next.js, client)** | `apiKey: "AIza..."` | `apiKey: (process.env.NEXT_PUBLIC_FIREBASE_API_KEY \|\| "")` |
| **Java / Spring Boot (Java)** | `String pw = "abc123";` | `String pw = (System.getenv("DB_PASSWORD") != null ? System.getenv("DB_PASSWORD") : "");` |
| **Spring Boot (Kotlin)** | `val pw = "abc123"` | `val pw = (System.getenv("DB_PASSWORD") ?: "")` |
| **Spring Boot (`@Value`)** | `@Value("plain-secret")` | `@Value("${SECRET_NAME}")` |
| **Spring Boot (.yml)** | `password: "abc123"` | `password: ${DB_PASSWORD}` |
| **Ruby** | `ENDPOINT = "https://hooks.slack.com/..."` | `ENDPOINT = ENV.fetch("SLACK_WEBHOOK_URL", "")` |

> [!IMPORTANT]
> 치환 결과에는 **원본 시크릿이 남지 않습니다** (fallback은 빈 문자열). 실행 환경에 `.env` 또는 환경변수가 없으면 값이 비므로, `blinder bridge`로 빌드 연동을 하거나 배포 환경에 변수를 주입하세요. 원래 코드로 되돌리려면 `blinder rollback`.

---

## 플랫폼별 유의사항

### 🍎 iOS (Objective-C)
- `NSString *const` → C 컴파일타임 제약 → Blinder가 `#define` 매크로로 자동 마이그레이션.
- `int`/`double` 등 원시 타입 상수는 자동치환 제외. 수동 처리 필요.

### 🍏 iOS (Swift / Info.plist)
- 코드: `Bundle.main.object(forInfoDictionaryKey:...)` 주입 + `Info.plist`에 같은 이름의 키 자동 추가.
- Info.plist 값: `__BLINDER_ENV_<VAR>__` 토큰으로 치환. (`$(VAR)`는 Xcode가 정의되지 않은 build setting으로 보고 빈 문자열로 확장하므로 사용하지 않음). 이 토큰은 재스캔 시 시크릿으로 다시 잡히지 않습니다.
- `.xcconfig`: 탐지·경고만 하고 자동 치환하지 않습니다 (build setting이 Info.plist로 이어지지 않을 수 있어 런타임 주입을 보장할 수 없음). 수동으로 옮기세요.
- 런타임 값 주입은 `blinder bridge`가 설치하는 Xcode Run Script가 담당: 빌드된 Info.plist에 `.env` 키를 추가하고 토큰을 실제 값으로 치환. Podfile이 있으면 `post_install` 훅으로 자동 등록, 없으면 수동 등록 안내.
- 1.3.0 이하 버전으로 bridge를 설치했다면 `blinder bridge`를 다시 실행해 Run Script를 갱신하세요.

### 🤖 Android (Kotlin / Java)
- 기본 치환: `BuildConfig.VARIABLE_NAME`. `blinder bridge`가 `app/build.gradle(.kts)`에 `.env` → BuildConfig 로더를 `plugins {}` 블록 바로 뒤에 주입하고 `defaultConfig`에서 호출 (Groovy: `loadDotenv(delegate)`, KTS: `loadDotenv()`), `buildFeatures.buildConfig`도 활성화. AGP 9.1 Groovy/KTS 양쪽에서 BuildConfig 생성 검증.
- `AndroidManifest.xml`: `${VARIABLE_NAME}` placeholder. `manifestPlaceholders` 등록 → bridge가 처리.

### 🦋 Flutter (Dart)
- `const String.fromEnvironment('VAR')` 치환 (Dart는 const 호출에서만 동작 보장).
- 빌드 시 `--dart-define-from-file=.env` 필수 → bridge가 IDE 실행 설정 + `f.sh` 래퍼 자동 추가.

### ⚛️ React (CRA / Vite / Next.js)
- 빌드 도구 자동 감지 (`react-scripts` / `vite` / `next` deps, 없으면 CRA로 간주).
- 번들러는 접두사가 붙은 변수만 클라이언트에 노출하므로 **`.env` 키에도 같은 접두사**를 붙여 기록: CRA `REACT_APP_*`, Vite `VITE_*`, Next.js 클라이언트 파일 `NEXT_PUBLIC_*` (서버 파일은 접두사 없음). 이미 접두사가 있는 이름에는 중복으로 붙이지 않음.
- **Next.js**: `pages/api/*` → 서버, `pages/*` 또는 `'use client'` → 클라이언트.

> [!WARNING]
> `VITE_*` / `REACT_APP_*` / `NEXT_PUBLIC_*` 값은 **브라우저 번들에 그대로 포함**됩니다. 공개 키(Firebase web config, Stripe publishable key 등)만 이 경로로 두고, 진짜 비밀 키는 서버로 옮기세요.

### ☕ Spring Boot
- `@Value("plain-secret")` → `@Value("${VAR}")` 자동 마이그레이션.
- 이미 `${prop:default}` 형태면 변환 보류 (fallback 의도 보호).
- `.properties` / `.yml` / `.xml` → `${VAR}` 형태 치환.

---

## 구조화 파일 자동치환 정책

`Info.plist`, `AndroidManifest.xml`, `gradle.properties`는 화이트리스트 기반으로만 자동치환:

| 파일 | 자동치환 대상 | 차단 대상 |
|---|---|---|
| Info.plist | `KAKAO_*`, `NAVER_*`, `GMSApiKey`, `*_API_KEY` 등 | `CFBundle*`, `NS*`, `UI*`, `LS*` |
| AndroidManifest meta-data | `com.kakao.sdk.*`, `com.google.android.geo.API_KEY` 등 | `androidx.*`, `com.google.android.gms.version` |
| gradle.properties | `API_KEY`/`TOKEN`/`PASSWORD` 힌트 포함 키 | `org.gradle.*`, `android.*`, `kotlin.*` |
| local.properties | (영구 차단) | 모든 키 |
| .xcconfig | (영구 차단) | 모든 키 |

---

## 두 워크플로 비교

| 구분 | `blind` 워크플로 | `mask` 워크플로 |
|---|---|---|
| **목적** | 시크릿을 `.env`로 분리, 코드 실행 가능 유지 | AI가 비즈니스 로직만 읽도록 시크릿 완전 제거 |
| **원본 코드** | 직접 수정 | 변경 없음 (별도 복사본) |
| **빌드 가능?** | ✅ (bridge 필요) | ❌ 읽기 전용 |
| **사용 시나리오** | 운영 / 팀 공유 / Git | AI 리뷰 / 외부 공유 |
| **대응 명령** | `blind` ↔ `rollback` | `mask` ↔ `restore` |
