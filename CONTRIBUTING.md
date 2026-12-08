# Contributing to Blinder

Thanks for helping. This page covers setup, tests, and PR rules.
To add a language/framework, follow the plugin guide in [docs/architecture.md](./docs/architecture.md).

> 한국어: 아래 절차는 언어와 무관하게 동일합니다. 질문은 이슈/Discussions에 한국어로 남겨도 됩니다.

## Ways to contribute

- **Bug reports** — false positives/negatives, build breakage after `blind`, `restore`/`rollback` failures. Use the issue templates.
- **New platform plugins** — Python, Go, PHP, Vue, … ([guide](./docs/architecture.md))
- **New secret patterns** — `src/detectors/patterns.ts` + positive *and* negative cases in `test/pattern_test.js`
- **Regression sample apps** — iOS, Android and Flutter have runners but no `sample-app/` yet (see below)
- **Docs** — keep `README.md` and `README_en.md` in sync

Never paste real secrets in issues, PRs or fixtures. Use obvious fakes (`sk_test_...`, `AKIA...EXAMPLE`).
Security vulnerabilities go through [SECURITY.md](./SECURITY.md), not public issues.

## Dev setup

Requires Node.js **20.12+**.

```bash
git clone https://github.com/YellowC-137/Blinder.git
cd Blinder
npm install        # also builds dist/ via the prepare script
npm link           # optional: `blinder` now runs your working copy (rebuild with `npm run build`)
```

Run from source without building: `node --import tsx bin/blinder.ts <command>`.

## Project layout

```text
bin/blinder.ts            CLI entry (commander)
bin/blinder-hook.ts       Claude Code PreToolUse hook entry
src/commands/             one file per command (blind→protect, mask, restore, rollback, hook, …)
src/services/             protectionService (auto-fix lifecycle), masking/restore/rollback, hookExec, pluginService
src/detectors/            scanner, patterns, structured-file parsers, external report import (Gitleaks/TruffleHog)
src/protectors/           keyClassifier — whitelist for structured-file auto-fix
src/platforms/            plugins: common, mobile/{ios,android,flutter}, backend/{node,java,springboot,ruby}, frontend/react
src/ast/                  tree-sitter (WASM) string-literal validation + bundled grammars
src/utils/                logger, i18n (ko/en), config, platform bridges
test/*.js                 plain JS tests, run with `node --import tsx`
test/regression/<p>/      build regressions: run.sh + expected-secrets.json (+ sample-app/)
```

## Tests

```bash
npx tsc --noEmit             # type check (strict)
npm test                     # unit, parser, classifier, data-loss and hook tests
npm run test:integration     # end-to-end protect → rollback migrations
npm run test:regression:<p>  # p = ios | android | flutter | node | java | springboot | react
```

Regression runners back up `test/regression/<p>/sample-app`, run `blind --yes` on it, check that every
`envVarName` in `expected-secrets.json` reached `.env`, build the app, then restore the backup. Timeout:
`BLINDER_REGRESSION_TIMEOUT` (seconds, default 600). Sample apps exist for node, java, springboot and react;
ios (macOS + Xcode 14+), android (Android SDK + `gradlew` in the sample) and flutter print `[SKIP]` until a
`sample-app/` is added — contributions welcome.

`test/test_blind.js` is a smoke test that skips unless a local `SmartCert_TEST` fixture exists.

## Pull requests

- Branch from `main`; keep the diff focused on one change.
- `npx tsc --noEmit`, `npm test` pass (plus `npm run test:integration` when touching auto-fix / rollback).
- Behavior change → a test that fails without it; user-facing change → docs (both READMEs) and `CHANGELOG.md` `[Unreleased]`.
- New user-facing strings go through `t()` with both `ko` and `en` entries in `src/utils/i18n.ts`.
- Fill in [the PR template](./.github/pull_request_template.md) and link the issue (`Fixes #123`).

## Commit messages

[Conventional Commits](https://www.conventionalcommits.org/): `<type>(<scope>): <summary>`, types
`feat` `fix` `docs` `test` `refactor` `perf` `chore`.

```text
feat(react): add NEXT_PUBLIC_ prefix for Next.js client files
fix(springboot): keep ${prop:default} placeholders in @Value
```

## Code of conduct

Be kind, be patient, assume good intent. Harassment or personal attacks lead to removal.
Report problems to the maintainers privately.
