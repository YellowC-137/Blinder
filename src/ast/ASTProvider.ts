import path from 'path';
// web-tree-sitter 0.25+: default export 제거, named export (Parser/Language) 사용
import { Parser, Language } from 'web-tree-sitter';
import fs from 'fs';
import { createRequire } from 'module';
import logger from '../utils/logger.js';
import { t } from '../utils/i18n.js';

const require = createRequire(import.meta.url);

interface ValidateMatchOptions {
  allowComments?: boolean;
}

/**
 * ASTProvider - web-tree-sitter를 활용한 다국어 AST 분석 엔진
 * (보안지침 §4: AST 기반 정밀 검증 로직)
 */
class ASTProvider {
  private parsers: Map<string, Parser>;
  private languages: Map<string, Language>;
  private initialized: boolean;
  private wasmDir: string;
  private disabled: boolean;
  private swiftBlocked: boolean;
  private _warnedSwift: boolean;

  constructor() {
    this.parsers = new Map();
    this.languages = new Map();
    this.initialized = false;
    this.disabled = false;
    this._warnedSwift = false;
    // Node v24+ 에서 tree-sitter-swift wasm 이 V8 Turboshaft 컴파일 중
    // "Fatal process out of memory: Zone" 으로 프로세스를 죽임 (재현 100%,
    // --liftoff/--no-wasm-tier-up 으로도 회피 불가). swift 그램마만 차단하고
    // 나머지 7개 언어는 정상 동작 확인됨 — 언어별 스트레스 테스트 결과
    // (300회 파싱) swift 만 crash. BLINDER_FORCE_AST=1 로 강제 해제 가능
    // (V8 이 고쳐진 미래 Node 버전용).
    const nodeVersion = parseInt(process.version.slice(1).split('.')[0], 10);
    this.swiftBlocked = nodeVersion >= 24 && process.env.BLINDER_FORCE_AST !== '1';
    const wasmsDir = path.dirname(require.resolve('tree-sitter-wasms/package.json'));
    this.wasmDir = path.join(wasmsDir, 'out');
  }

  /**
   * 트리시터 초기화 및 언어 로드
   *
   * WebAssembly가 비활성화된 환경(--jitless 등)에서는
   * 에러 스팸 없이 조용히 disabled 상태로 전환한다.
   */
  async init(): Promise<boolean> {
    if (this.initialized) return true;

    try {
      // 런타임 wasm 파일명: ≤0.25 는 tree-sitter.wasm, 0.26+ 는 web-tree-sitter.wasm
      let selfWasmPath: string;
      try {
        selfWasmPath = require.resolve('web-tree-sitter/tree-sitter.wasm');
      } catch {
        selfWasmPath = require.resolve('web-tree-sitter/web-tree-sitter.wasm');
      }
      await Parser.init({
        locateFile(): string { return selfWasmPath; }
      });
      this.initialized = true;
      return true;
    } catch (err) {
      logger.error(t('ast_init_failed', { msg: (err as Error).stack || (err as Error).message }));
      this.disabled = true;
      return false;
    }
  }

  /**
   * 언어별 WASM 로드
   */
  async loadLanguage(langId: string): Promise<Language> {
    if (this.languages.has(langId)) return this.languages.get(langId)!;

    const wasmPath = path.join(this.wasmDir, `tree-sitter-${langId}.wasm`);
    logger.debug(t('ast_wasm_loading', { path: wasmPath }));
    if (!fs.existsSync(wasmPath)) {
      throw new Error(t('ast_wasm_not_found', { lang: langId, path: wasmPath }));
    }

    try {
      const lang = await Language.load(wasmPath);
      this.languages.set(langId, lang);
      return lang;
    } catch (err) {
      try {
        const wasmBuffer = fs.readFileSync(wasmPath);
        const lang = await Language.load(wasmBuffer);
        this.languages.set(langId, lang);
        return lang;
      } catch (innerErr) {
        logger.debug(t('ast_load_err', { lang: langId, msg: (innerErr as Error).stack || (innerErr as Error).message }));
        throw new Error(t('ast_load_failed', { lang: langId, msg: (innerErr as Error).message || 'Unknown error' }));
      }
    }
  }

  /**
   * 언어별 전용 Parser 인스턴스 반환 (동시성 안전)
   */
  async getParser(langId: string): Promise<Parser> {
    if (this.parsers.has(langId)) return this.parsers.get(langId)!;
    const lang = await this.loadLanguage(langId);
    const parser = new Parser();
    parser.setLanguage(lang);
    this.parsers.set(langId, parser);
    return parser;
  }

  /**
   * 시크릿 후보가 실제 문자열 리터럴 내부인지 검증
   *
   * AST 엔진이 비활성화(disabled)된 경우 정규식 결과를 그대로 신뢰한다.
   */
  async validateMatch(
    filePath: string,
    langId: string,
    _matchValue: string,
    startOffset: number,
    opts: ValidateMatchOptions = {}
  ): Promise<boolean> {
    // WASM 비활성화 상태면 즉시 regex fallback
    if (this.disabled) return true;
    // swift 그램마는 Node 24+ V8 크래시 유발 — regex 결과 신뢰 (생성자 주석 참고)
    if (langId === 'swift' && this.swiftBlocked) {
      if (!this._warnedSwift) {
        this._warnedSwift = true;
        logger.warn(t('ast_swift_disabled'));
      }
      return true;
    }
    if (!this.initialized && !(await this.init())) return true; // Fallback to Regex

    try {
      const parser = await this.getParser(langId);

      const sourceCode = fs.readFileSync(filePath, 'utf8');
      // 0.25+ 에서 parse() 가 null 반환 가능 (취소/타임아웃)
      const tree = parser.parse(sourceCode);
      if (!tree) return true; // Fallback to Regex

      // Trees live in WASM memory (not GC'd) — always release.
      try {
        // 해당 오프셋에 있는 노드 찾기
        const node = tree.rootNode.descendantForIndex(startOffset);

        if (!node) return false;

        // 노드 타입 검사 (언어별로 다를 수 있음)
        const type = node.type.toLowerCase();
        // preproc_arg: a #define body is unparsed raw text in C-family grammars,
        // so `#define K @"secret"` never yields a string node.
        const isString = type.includes('string') || type.includes('literal') || type.includes('text') || type === 'preproc_arg';
        const isComment = type.includes('comment');

        // 주석 내부에 있으면 기본은 거부. 단, 사용자가 명시적으로 주석 스캔을 옵트인한 경우(opts.allowComments)에는
        // 정규식이 이미 시크릿 형태를 확정했으므로 매치를 통과시킨다.
        if (isComment) return opts.allowComments === true;

        // 문자열 리터럴 내부인지 확인
        return isString;
      } finally {
        tree.delete();
      }
    } catch (err) {
      // AST 실패 시 디버그 로그만 남기고 조용히 Regex 결과로 대체
      logger.debug(t('ast_skipped', { file: path.basename(filePath), msg: (err as Error).message }));
      return true; // 에러 시 안전하게 정규식 결과 신뢰 (Fallback)
    }
  }

  /**
   * 언어 식별자 매핑
   */
  getLangId(ext: string): string | undefined {
    const mapping: Record<string, string> = {
      '.swift': 'swift',
      '.m': 'objc',
      '.h': 'objc',
      '.mm': 'objc',
      '.kt': 'kotlin',
      '.java': 'java',
      '.dart': 'dart',
      '.js': 'javascript',
      '.mjs': 'javascript',
      '.cjs': 'javascript',
      '.jsx': 'javascript',
      '.ts': 'typescript',
      '.tsx': 'tsx'
    };
    return mapping[ext];
  }
}

export default new ASTProvider();
