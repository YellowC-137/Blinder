/**
 * scannerHelpers
 *
 * scanner.js 가 661 LOC 단일 파일이라 가독성/테스트가 어려웠음.
 * 외부 부수효과 없는 순수 헬퍼 함수만 모아 분리한다:
 *   - false-positive 휴리스틱
 *   - 코멘트/플레이스홀더 감지
 *   - 엔트로피 계산
 *   - XML 코멘트 범위 수집
 *   - 라인 번호 / env 이름 정규화
 *   - 매치 상세 추출 (Objective-C 등 언어 특수 처리)
 */

import type { SecretPattern } from '../types/index.js';
import type { Platform } from '../platforms/types.js';

/**
 * 매치가 false-positive 가능성이 큰지 판단.
 * 파일 경로 또는 라인에 example/sample/placeholder 등 키워드가 있으면 true.
 */
export function isFalsePositive(line: string, filePath: string): boolean {
  const lowerLine = line.toLowerCase();
  const lowerPath = filePath.toLowerCase();
  const ignoreKeywords = ['example', 'sample', 'placeholder', 'demo', 'mock', 'dummy'];
  return ignoreKeywords.some(kw => lowerPath.includes(kw) || lowerLine.includes(kw));
}

/**
 * 테스트 키 여부 판정 — severity 를 LOW 로 강등하기 위한 시그널.
 */
export function isTestKey(line: string, filePath: string, matchValue: string): boolean {
  const lowerLine = line.toLowerCase();
  const lowerPath = filePath.toLowerCase();
  const lowerMatch = matchValue.toLowerCase();
  return /\btest\b/.test(lowerPath) || /\btest\b/.test(lowerLine) || /\btest\b/.test(lowerMatch);
}

// C/ObjC/Swift 전처리 지시문. common 등의 `#` 코멘트 규칙이 모든 파일에
// 적용되므로 `#define K @"secret"` 이 코멘트로 오판되지 않게 제외한다.
// `#` 바로 뒤에 붙은 경우만 — YAML/Ruby 의 `# if ...` 코멘트는 그대로 코멘트.
const PREPROCESSOR_DIRECTIVE = /^\s*#(define|include|import|if|ifdef|ifndef|elif|else|endif|undef|pragma|error|warning|line)\b/;

/**
 * 라인이 단일행 코멘트인지 — 플랫폼별 commentRegex 사용.
 */
export function isCommentLine(line: string, platforms: Platform[]): boolean {
  if (PREPROCESSOR_DIRECTIVE.test(line)) return false;
  return platforms.some(p => p.commentRegex && p.commentRegex.test(line));
}

/**
 * Shannon entropy (bits/char). 무작위/암호화 시크릿은 보통 ≥ 3.5,
 * 더미/반복 문자열(예: "xxxxx", "password")은 훨씬 낮음.
 */
function shannonEntropy(s: string): number {
  if (!s || typeof s !== 'string') return 0;
  const counts = new Map<string, number>();
  for (const c of s) counts.set(c, (counts.get(c) || 0) + 1);
  let entropy = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/** Blinder 가 직접 넣은 토큰 — 재스캔 시 시크릿으로 다시 잡으면 안 된다. */
export function isBlinderToken(value: string): boolean {
  return /^__BLINDER_[A-Za-z0-9_]+__$/.test(value.trim());
}

/**
 * 흔한 더미/플레이스홀더 문자열 (대소문자 무시).
 */
function isPlaceholderValue(value: string): boolean {
  const v = value.trim().toLowerCase();
  const literals = new Set([
    'password', 'passwd', 'changeme', 'change-me', 'changethis',
    'your_secret_here', 'your-secret-here', 'your_api_key', 'your-api-key',
    'placeholder', 'example', 'sample', 'todo', 'tbd',
    'secret', 'token', 'apikey', 'api_key', 'api-key',
    'string', 'value', 'replace_me', 'replace-me',
    'test', 'foo', 'bar', 'foobar', 'none', 'null', 'undefined', 'dummy'
  ]);
  if (literals.has(v)) return true;
  // Blinder's own tokens (__BLINDER_X__ mask tags, __BLINDER_ENV_X__ plist values)
  if (isBlinderToken(value)) return true;
  if (/^x{4,}$/i.test(v)) return true;
  if (/^\*{4,}$/.test(v)) return true;
  if (/^[._\-]{3,}$/.test(v)) return true;
  return false;
}

/**
 * 매치를 false-positive 로 강등할지 판정.
 * 변수명 블랙리스트(예: STATUS_CODE) + 플레이스홀더 + 길이/엔트로피 게이트.
 */
export function isLowConfidenceMatch(matchValue: string, patternName: string, varName: string = ''): boolean {
  if (varName) {
    const blacklist = /\b(?:CMD|RSP|MSG|COLOR|ERR_CODE|RSP_CODE|STATUS_CODE)\b|(?:^|_)(?:TYPE|ID|FLAG|NAME|TITLE|DESC|TEXT|STR_KEY|PARAM|FIELD|ATTR|PROP|VAL)(?:_|$)/i;
    if (blacklist.test(varName)) return true;
  }

  if (isPlaceholderValue(matchValue)) return true;

  if (patternName.includes('Config String') || patternName.includes('Macro String') || patternName.includes('Generic')) {
    if (matchValue.length < 8) return true;
    if (/^\d+$/.test(matchValue)) return true;
    // catch-all 패턴은 더 엄격한 엔트로피 게이트 필요 — "your_secret_here_yes" 같은
    // 20자 반복 플레이스홀더가 그렇지 않으면 통과함.
    if (matchValue.length >= 16 && shannonEntropy(matchValue) < 3.0) return true;
  }

  return false;
}

/**
 * XML/HTML 메타데이터 블록의 [start,end) 바이트 오프셋 수집.
 *   - <!-- ... --> 코멘트
 *   - <!DOCTYPE ... >, <!ENTITY ... > 같은 선언
 * pom.xml 코멘트 / checkstyle DOCTYPE URL 같은 곳의 오탐 방지용.
 */
export function collectXmlCommentRanges(content: string): [number, number][] {
  const ranges: [number, number][] = [];
  let i = 0;
  while (i < content.length) {
    const open = content.indexOf('<!', i);
    if (open === -1) break;
    if (content.startsWith('<!--', open)) {
      const close = content.indexOf('-->', open + 4);
      if (close === -1) { ranges.push([open, content.length]); break; }
      ranges.push([open, close + 3]);
      i = close + 3;
    } else {
      const close = content.indexOf('>', open + 2);
      if (close === -1) { ranges.push([open, content.length]); break; }
      ranges.push([open, close + 1]);
      i = close + 1;
    }
  }
  return ranges;
}

/**
 * 개행 오프셋 테이블 생성 — lineNumberAt 과 함께 사용.
 * (scanner / plistParser / manifestParser 가 공유)
 */
export function buildLineIndex(content: string): number[] {
  const starts: number[] = [0];
  for (let i = 0; i < content.length; i++) {
    if (content.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

/**
 * 문자열 오프셋 → 1-based 라인 번호 (이진 탐색).
 */
export function lineNumberAt(lineStarts: number[], index: number): number {
  let lo = 0, hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

/**
 * env 이름 충돌 회피 — 같은 base 가 다른 값으로 점유되어 있으면 `_N` 부여.
 * 같은 값이면 기존 이름 재사용. used 맵에 결과를 기록하고 반환.
 */
export function dedupeEnvName(base: string, value: string, used: Map<string, string>): string {
  let name = base;
  const existing = used.get(name);
  if (existing !== undefined && existing !== value) {
    let counter = 1;
    while (used.has(`${base}_${counter}`) && used.get(`${base}_${counter}`) !== value) counter++;
    name = `${base}_${counter}`;
  }
  used.set(name, value);
  return name;
}

/**
 * 환경변수 이름 정규화 — POSIX 호환 [A-Z0-9_] 만 허용.
 */
export function sanitizeEnvName(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * 매치 결과에서 (matchValue, varName) 추출.
 * Objective-C 패턴은 capture group 구조가 달라 분기 처리.
 */
export function extractMatchDetails(
  pattern: SecretPattern,
  match: RegExpExecArray,
  content: string,
  ext: string
): { matchValue: string; varName: string } {
  let matchValue = match[0];
  let varName = '';

  if (pattern.name === 'Objective-C Config String' && match[1]) {
    varName = match[1];
    matchValue = match[2];
  } else if (pattern.name === 'Objective-C Macro String' && match[1]) {
    varName = match[1];
    matchValue = match[2];
  } else {
    for (let g = match.length - 1; g >= 1; g--) {
      if (match[g] !== undefined) {
        matchValue = match[g];
        break;
      }
    }
  }

  // Objective-C 헤더 .h/.m/.mm 에서 변수명을 lookback 으로 보강
  if (!varName && (ext === '.m' || ext === '.h' || ext === '.mm')) {
    const lineStart = content.lastIndexOf('\n', match.index) + 1;
    const preMatch = content.substring(lineStart, match.index);
    const lookbackRegex = /(?:NSString\s*\*\s*const|const\s+NSString\s*\*|#define)\s+([a-zA-Z0-9_]+)\s*(?:=)?\s*@?\s*["']?$/i;
    const varMatch = preMatch.trim().match(lookbackRegex);
    if (varMatch) varName = varMatch[1];
  }

  return { matchValue, varName };
}

/**
 * 환경변수 이름 결정 + 충돌 회피. 동일 base 가 다른 값으로 이미 점유되면
 * `_1, _2, ...` 인덱스 부여. 이후 reindexEnvVarNames 가 dedup 후 재정렬.
 */
export function getEnvVarName(
  pattern: SecretPattern,
  varName: string,
  match2: string | undefined,
  usedEnvNames: Map<string, string>,
  matchValue: string
): string {
  let baseEnvName = sanitizeEnvName(pattern.name);
  if ((pattern.name === 'Objective-C Config String' || pattern.name === 'Objective-C Macro String') && varName) {
    baseEnvName = sanitizeEnvName(varName);
  } else if (pattern.name === 'Objective-C Config Number' && match2) {
    baseEnvName = sanitizeEnvName(match2);
  }
  if (!baseEnvName) baseEnvName = 'SECRET';

  return dedupeEnvName(baseEnvName, matchValue, usedEnvNames);
}

