import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import logger from '../utils/logger.js';
import inquirer from 'inquirer';
import { applyAutoFixes, prepareEnvContent, findPlatformForExtension } from '../services/protectionService.js';
import { t } from '../utils/i18n.js';
import type { ProtectionOptions } from '../platforms/types.js';
import type { ScanResult, CodeSecretMatch, Migration } from '../types/index.js';


/**
 * Resolve the value to write into `.env` for a detected secret.
 *
 * The scanner already isolates the bare secret value via each pattern's
 * capture group (see extractMatchDetails), so the match IS the value. Earlier
 * code additionally split on `=`/`:` and kept the last segment — that silently
 * truncated base64 secrets whose value ends in `=` padding (AWS secret keys,
 * crypto salt/IV) and passwords containing `:`, writing a corrupt `.env`.
 * Return the match verbatim.
 */
export function deriveEnvSecretValue(match: string): string {
  return match;
}

export async function protectSecrets(repoPath: string, scanResults: ScanResult[], options: ProtectionOptions = {}): Promise<void> {
  // Filter out sensitive file warnings
  const codeSecrets = scanResults.filter((r): r is CodeSecretMatch => !r.isSensitiveFile);

  if (codeSecrets.length === 0) {
    logger.success(t('protect_no_secrets'));
    return;
  }

  // Commented-out secret lines are NOT auto-replaced — they're already inert
  // code and rewriting them to env-var calls would introduce dead env lookups.
  // Surface them so the user can delete the lines manually.
  const commentedSecrets = codeSecrets.filter((r: CodeSecretMatch) => r.isComment);
  const liveSecrets = codeSecrets.filter((r: CodeSecretMatch) => !r.isComment);

  if (commentedSecrets.length > 0) {
    logger.warn(t('commented_protect_warn', { count: commentedSecrets.length }));
    commentedSecrets.forEach((r: CodeSecretMatch) => {
      logger.info(`  - ${r.file}:${r.line}  ${r.patternName}`);
      logger.info(`      ${r.content.split(r.match).join(logger.maskSecret(r.match))}`);
    });
    logger.info(t('commented_protect_hint'));
  }

  // The .env key must be the name the rewritten code reads — some platforms
  // prefix it (React: VITE_/REACT_APP_/NEXT_PUBLIC_). Same platform choice as
  // applyAutoFixes, so the accessor and the .env entry always agree.
  const platforms = options.platforms || [];
  const withPlatformName = (r: CodeSecretMatch): CodeSecretMatch => {
    const p = platforms.length > 0 ? findPlatformForExtension(platforms, path.extname(r.file)) : undefined;
    if (!p?.envVarNameFor || !r.envVarName) return r;
    return { ...r, envVarName: p.envVarNameFor(r.envVarName, { repoPath, relPath: r.file, absPath: path.join(repoPath, r.file) }) };
  };

  // Group results
  const fixableSecrets = liveSecrets.filter((r: CodeSecretMatch) => r.isFixable !== false).map(withPlatformName);
  const prodReady = fixableSecrets.filter((r: CodeSecretMatch) => !r.isTestKey);
  const testKeys = fixableSecrets.filter((r: CodeSecretMatch) => r.isTestKey);

  if (fixableSecrets.length === 0) {
    logger.success(t('protect_no_fixable'));
    return;
  }

  const envPath: string = path.join(repoPath, '.env');
  const envExamplePath: string = path.join(repoPath, '.env.example');
  
  let envContent: string = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  let envExampleContent: string = fs.existsSync(envExamplePath) ? fs.readFileSync(envExamplePath, 'utf8') : '';

  logger.header(t('protect_header'));
  if (options.dryRun) {
    logger.warn(t('dryrun_warn'));
  }
  
  let fixMode: string | undefined = options.mode;

  if (!fixMode) {
    const answer = await inquirer.prompt<{ fixMode: string }>([
      {
        type: 'rawlist',
        name: 'fixMode',
        message: t('prompt_choose_proceed'),
        choices: [
          { name: t('choice_auto'), value: 'auto' },
          { name: t('choice_manual'), value: 'manual' }
        ]
      }
    ]);
    fixMode = answer.fixMode;
  }

  const isAutoMode: boolean = fixMode === 'auto';
  const allSelectedSecrets: Array<ScanResult & { envVarName: string; secretValue: string }> = [];

  // Stage 1: Production-ready keys
  if (prodReady.length > 0) {
    logger.info(t('protect_processing_prod', { count: prodReady.length }));
    const results = await processSecretGroupInteraction(prodReady, isAutoMode);
    
    const envUpdate = prepareEnvContent(results, envContent);
    allSelectedSecrets.push(...envUpdate.selected);
    envContent = envUpdate.envContent;
    envExampleContent += envUpdate.envExampleContent;
  }

  // Stage 2: Test keys (conditional)
  if (testKeys.length > 0) {
    let includeTests: boolean = isAutoMode;
    if (!isAutoMode) {
      const answer = await inquirer.prompt<{ includeTests: boolean }>([
        {
          type: 'confirm',
          name: 'includeTests',
          message: t('prompt_include_tests', { count: testKeys.length }),
          default: false
        }
      ]);
      includeTests = answer.includeTests;
    }

    if (includeTests) {
      const results = await processSecretGroupInteraction(testKeys, isAutoMode);
      const envUpdate = prepareEnvContent(results, envContent);
      allSelectedSecrets.push(...envUpdate.selected);
      envContent = envUpdate.envContent;
      envExampleContent += envUpdate.envExampleContent;
    }
  }

  if (allSelectedSecrets.length > 0) {
    if (!options.dryRun) {
      fs.writeFileSync(envPath, envContent);
      fs.writeFileSync(envExamplePath, envExampleContent);
      logger.success(t('protect_env_updated'));
    }
    
    if (fixMode === 'auto') {
      // Earlier runs' migrations must survive: overwriting them makes rollback
      // forget those rewrites and then delete the .env that holds their values.
      // Read before touching sources so a corrupt file aborts cleanly.
      const metadataPath: string = path.join(repoPath, '.blinder_protect.json');
      let previousMigrations: Migration[] = [];
      if (fs.existsSync(metadataPath)) {
        try {
          const prev = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
          if (!Array.isArray(prev?.migrations)) throw new Error('missing "migrations" array');
          previousMigrations = prev.migrations;
        } catch (err) {
          throw new Error(t('protect_metadata_unreadable', { msg: (err as Error).message }));
        }
      }

      logger.info(options.dryRun ? t('protect_plan_autofix') : t('protect_apply_autofix'));
      const migrations: Migration[] = await applyAutoFixes(repoPath, allSelectedSecrets, options);

      if (!options.dryRun && migrations.length > 0) {
        const metadata = {
          version: '1.0',
          createdAt: new Date().toISOString(),
          migrations: [...previousMigrations, ...migrations]
        };
        fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2));
        logger.success(t('protect_metadata_saved'));
      }
    } else {
      showManualInstructions();
    }
  } else {
    logger.info(t('protect_no_selection'));
  }
}

async function processSecretGroupInteraction(group: CodeSecretMatch[], autoFix: boolean = false): Promise<Array<CodeSecretMatch & { envVarName: string; secretValue: string }>> {
  const selected: Array<CodeSecretMatch & { envVarName: string; secretValue: string }> = [];
  for (const res of group) {
    const { match, patternName, file, line, isTestKey } = res;
    const secretValue: string = deriveEnvSecretValue(match);

    const envVarName: string = res.envVarName || patternName.toUpperCase().replace(/\s+/g, '_');
    const label: string = isTestKey ? '[TEST]' : '[PROD]';
    
    let confirm: boolean = autoFix;
    if (!autoFix) {
      const prompt = await inquirer.prompt<{ confirm: boolean }>([
        {
          type: 'confirm',
          name: 'confirm',
          message: t('protect_prompt_migrate', { label, secret: logger.maskSecret(secretValue), file, line, env: envVarName }),
          default: !isTestKey
        }
      ]);
      confirm = prompt.confirm;
    } else {
      logger.info(t('protect_auto_migrating', { label, secret: logger.maskSecret(secretValue), file, line }));
    }

    if (confirm) {
      selected.push({ ...res, envVarName, secretValue });
    }
  }
  return selected;
}

function showManualInstructions(): void {
  logger.header(t('protect_manual_req'));
  logger.info(t('protect_manual_desc'));
  logger.divider();
  logger.info(chalk.bold(t('protect_manual_examples')));
  logger.info(t('protect_manual_flutter', { platform: chalk.yellow('Flutter') }));
  logger.info(t('protect_manual_ios', { platform: chalk.yellow('iOS') }));
  logger.info(t('protect_manual_android', { platform: chalk.yellow('Android') }));
  logger.info(t('protect_manual_node', { platform: chalk.yellow('Node.js') }));
  logger.divider();
  logger.success(t('protect_manual_success'));
}
