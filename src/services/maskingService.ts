import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import logger from '../utils/logger.js';
import { t } from '../utils/i18n.js';
import { mapPathFor, legacyMapPathFor } from '../utils/mapPath.js';
import type { MaskingMap, ScanResult, CodeSecretMatch } from '../types/index.js';
import type { MaskOptions } from '../platforms/types.js';

/**
 * prepareMaskDir
 * A reused maskDir keeps stale masked files that are absent from the new
 * map's allFiles — restore then classifies them as "added" and copies
 * placeholder text over the real sources. Clear the dir, but only when a
 * previous map proves Blinder created THIS directory; otherwise refuse.
 *
 * Returns true if the dir exists and is Blinder-owned (i.e. cleared, or would
 * be cleared when `checkOnly`). Throws if it exists but isn't Blinder-owned.
 * Called early from mask.ts with `checkOnly` (fail before the scan, prompt
 * before deleting) and again from performMasking to do the actual clear.
 */
export function prepareMaskDir(repoPath: string, maskDir: string, checkOnly: boolean): boolean {
  if (!fs.existsSync(maskDir)) return false;

  let ownedByBlinder = false;
  const prevMapPath = mapPathFor(repoPath, maskDir);
  if (fs.existsSync(prevMapPath)) {
    // Maps are keyed by basename — two different dirs can share one. Only the
    // recorded maskDir path proves ownership; a map without it proves nothing.
    try {
      const prev = JSON.parse(fs.readFileSync(prevMapPath, 'utf8')) as MaskingMap;
      ownedByBlinder = prev.maskDir === path.relative(repoPath, maskDir);
    } catch { /* unreadable map proves nothing */ }
  }
  // Pre-relocation maskDirs carry their map inside the dir itself.
  if (!ownedByBlinder && fs.existsSync(legacyMapPathFor(maskDir))) ownedByBlinder = true;

  if (!ownedByBlinder) throw new Error(t('mask_dir_exists_err', { dir: maskDir }));

  if (checkOnly) return true;
  fs.rmSync(maskDir, { recursive: true, force: true });
  logger.info(t('mask_dir_cleared', { dir: maskDir }));
  return true;
}

/**
 * performMasking
 * (보안지침 §6: AI 에이전트 전송용 프로젝트 마스킹 복사본 생성 로직)
 */
export async function performMasking(
  repoPath: string,
  allFiles: string[],
  results: ScanResult[],
  maskDir: string,
  options: MaskOptions = {}
): Promise<MaskingMap> {
  const mappingData: MaskingMap = {
    version: '1.0',
    createdAt: new Date().toISOString(),
    projectRoot: repoPath,
    // Ownership proof for prepareMaskDir: maps are basename-keyed, so without
    // this a same-basename foreign directory could be cleared on re-mask.
    maskDir: path.relative(repoPath, maskDir),
    mappings: {},
    fileHashes: {},
    allFiles: []
  };

  const secretsByFile = results.reduce<Record<string, ScanResult[]>>((acc, s) => {
    // Sensitive-file warnings name a whole file, not a value to redact.
    if (s.isSensitiveFile) return acc;
    if (!acc[s.file]) acc[s.file] = [];
    acc[s.file].push(s);
    return acc;
  }, {});

  const dryRun = options.dryRun === true;

  prepareMaskDir(repoPath, maskDir, dryRun);
  if (!dryRun && !fs.existsSync(maskDir)) {
    fs.mkdirSync(maskDir, { recursive: true });
  }

  for (const relPath of allFiles) {
    // Defensive: a crafted entry must not escape maskDir
    if (path.isAbsolute(relPath) || relPath.split(/[\\/]/).includes('..')) {
      logger.debug(`Skipping unsafe path: ${relPath}`);
      continue;
    }
    const srcPath = path.join(repoPath, relPath);
    const destPath = path.join(maskDir, relPath);

    try {
      const st = fs.lstatSync(srcPath);
      // A symlink may point outside the repo; copying it would leak its target.
      if (st.isSymbolicLink()) {
        logger.warn(t('mask_symlink_skipped', { file: relPath }));
        continue;
      }
      if (st.isDirectory()) continue;
    } catch (err) {
      logger.debug(`Skipping ${relPath}: ${(err as Error).message}`);
      continue;
    }

    const destFolder = path.dirname(destPath);
    if (!dryRun && !fs.existsSync(destFolder)) {
      fs.mkdirSync(destFolder, { recursive: true });
    }

    try {
      if (secretsByFile[relPath]) {
        let content = fs.readFileSync(srcPath, 'utf8');
        const secrets = secretsByFile[relPath] as CodeSecretMatch[];
        // Stable sort: by match length descending, then envVarName for determinism
        secrets.sort((a, b) => b.match.length - a.match.length || a.envVarName.localeCompare(b.envVarName));

        for (const s of secrets) {
          const mask = `__BLINDER_${s.envVarName}__`;
          // Skip if the match value isn't actually present (likely already
          // masked by a prior pattern with a different envVarName but same
          // match value — registering this file under the unused tag would
          // trigger a false "Missing Redaction Tag" during restore).
          const beforeContent = content;
          content = content.split(s.match).join(mask);
          const replaced = content !== beforeContent;

          if (!mappingData.mappings[s.envVarName]) {
            mappingData.mappings[s.envVarName] = {
              originalValue: s.match,
              redactedTag: mask,
              files: []
            };
          }
          if (replaced && !mappingData.mappings[s.envVarName].files.includes(relPath)) {
            mappingData.mappings[s.envVarName].files.push(relPath);
          }
        }
        if (!dryRun) fs.writeFileSync(destPath, content);
      } else if (!dryRun) {
        fs.copyFileSync(srcPath, destPath);
      }

      // Stream-based hashing to save memory. Skipped in dry-run — destPath
      // is never written, so there is nothing on disk to hash.
      if (!dryRun) {
        mappingData.fileHashes[relPath] = await calculateHash(destPath);
      }
      mappingData.allFiles.push(relPath);
    } catch (err) {
      logger.error(t('masking_file_failed', { file: relPath, msg: (err as Error).message }));
      // Continue with other files even if one fails
    }
  }

  // The map holds every original secret value — keep it OUTSIDE maskDir so
  // sharing the masked directory with an AI agent cannot leak secrets.
  // Dry-run returns the in-memory preview without touching disk.
  if (!dryRun) {
    const mapPath = mapPathFor(repoPath, maskDir);
    fs.mkdirSync(path.dirname(mapPath), { recursive: true });
    fs.writeFileSync(mapPath, JSON.stringify(mappingData, null, 2));

    const agentsMd = `# AI Agent Instructions

DO NOT ATTEMPT to read, create, or request \`.env\` files, \`.env.*\`, or any sensitive credentials.
This project has been masked by Blinder to protect sensitive data.
Secret values have been replaced with \`__BLINDER_VARNAME__\` tags.
Do not modify these tags. They will be automatically restored to their original values when this directory is merged back into the source.
`;
    fs.writeFileSync(path.join(maskDir, 'agents.md'), agentsMd);
  }

  return mappingData;
}

function calculateHash(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk: Buffer) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', (err: Error) => reject(err));
  });
}
