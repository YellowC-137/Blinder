import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { escapeRegExp } from '../utils/regexGuard.js';
import type { MaskingMap } from '../types/index.js';

interface ImportInfo {
  importRegex: RegExp;
}

interface RepairResult {
  content: string;
  fixed: number;
  details: string[];
}

/**
 * repairMissingImports
 */
export function repairMissingImports(fileName: string, originalContent: string, newContent: string): RepairResult {
  const ext = path.extname(fileName);
  const info = getLanguageSpecificImportInfo(ext);
  if (!info) return { content: newContent, fixed: 0, details: [] };

  const originalLines = originalContent.split('\n');
  const newLines = newContent.split('\n');
  const newContentString = newContent;

  const originalImports = originalLines
    .filter(line => info.importRegex.test(line))
    .map(line => {
      const match = line.match(info.importRegex);
      return { full: line.trim(), identifier: match![1] || match![0] };
    });

  const currentImports = new Set(newLines.filter(line => info.importRegex.test(line)).map(line => line.trim()));
  const missing = originalImports.filter(imp => !currentImports.has(imp.full));
  
  const toRestore: string[] = [];
  for (const imp of missing) {
    const id = imp.identifier.split('.').pop();
    if (!id) continue;
    const usageRegex = new RegExp(`\\b${escapeRegExp(id)}\\b`);
    if (usageRegex.test(newContentString)) {
      toRestore.push(imp.full);
    }
  }

  if (toRestore.length === 0) return { content: newContent, fixed: 0, details: [] };

  let insertIndex = -1;
  for (let i = newLines.length - 1; i >= 0; i--) {
    if (info.importRegex.test(newLines[i])) {
      insertIndex = i + 1;
      break;
    }
  }

  if (insertIndex === -1) {
    const packageRegex = /^(?:package|module)\s+/;
    for (let i = 0; i < newLines.length; i++) {
      if (packageRegex.test(newLines[i])) {
        insertIndex = i + 1;
        break;
      }
    }
  }
  
  if (insertIndex === -1) insertIndex = 0;

  const resultLines = [...newLines];
  resultLines.splice(insertIndex, 0, ...toRestore);

  return {
    content: resultLines.join('\n'),
    fixed: toRestore.length,
    details: toRestore
  };
}

function getLanguageSpecificImportInfo(ext: string): ImportInfo | null {
  switch (ext) {
    case '.kt':
    case '.java':
      return { importRegex: /^import\s+([\w\.]+);?/ };
    case '.swift':
      return { importRegex: /^import\s+([\w\s]+)/ };
    case '.dart':
      return { importRegex: /^import\s+['"]([^'"]+)['"]/ };
    case '.m':
    case '.h':
    case '.mm':
      return { importRegex: /^#import\s+["<]([^">]+)[">]/ };
    default:
      return null;
  }
}

/**
 * hasBeenModifiedByAI
 */
function hasBeenModifiedByAI(relPath: string, maskedContent: string, originalContent: string, mapData: MaskingMap): boolean {
  let remasked = originalContent;
  const sortedMappings = Object.entries(mapData.mappings)
    .sort((a, b) => b[1].originalValue.length - a[1].originalValue.length);
    
  for (const [, info] of sortedMappings) {
    if (info.files.includes(relPath)) {
      remasked = remasked.split(info.originalValue).join(info.redactedTag);
    }
  }
  return remasked !== maskedContent;
}

// OS-generated metadata files that appear in mask dirs after the user opens
// them in Finder/Explorer. Excluded from change detection so they don't show
// up as "Added" by AI.
const OS_METADATA_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', 'ehthumbs.db', 'agents.md']);

function isOsMetadata(relPath: string): boolean {
  const base = path.basename(relPath);
  return OS_METADATA_FILES.has(base);
}

interface DetectChangesOptions {
  paths?: string[];
}

interface ChangeReport {
  modified: string[];
  added: string[];
  deleted: string[];
  /** Symlinks found in the masked copy — never followed, never applied. */
  symlinks: string[];
  unchanged: number;
}

/**
 * detectChanges
 */
export function detectChanges(maskDir: string, repoPath: string, mapData: MaskingMap, options: DetectChangesOptions = {}): ChangeReport {
  const changes: ChangeReport = { modified: [], added: [], deleted: [], symlinks: [], unchanged: 0 };
  const { allFiles } = mapData;

  // The masked copy is untrusted (an agent wrote to it) and mask never creates
  // symlinks, so a symlink here could point at .env or ~/.ssh — reading through
  // it would copy that target into the repo. Never follow: list it as present
  // (so the original isn't reported "deleted") and report it as unapplied.
  const relOf = (d: fs.Dirent): string =>
    path.relative(maskDir, path.join((d as any).parentPath ?? (d as any).path ?? maskDir, d.name));
  const entries = fs.readdirSync(maskDir, { recursive: true, withFileTypes: true })
    .filter(d => d.isFile() || d.isSymbolicLink())
    .filter(d => { const f = relOf(d); return f !== '.blinder_map.json' && !isOsMetadata(f); });
  const symlinkSet = new Set(entries.filter(d => d.isSymbolicLink()).map(relOf));
  const currentFiles = entries.map(relOf);

  const pathPrefixes = options.paths && options.paths.length > 0 ? options.paths : [];
  const isTarget = (f: string): boolean => pathPrefixes.length === 0 || pathPrefixes.some(p => f.startsWith(p));

  const filteredAll = allFiles.filter(isTarget);
  const filteredCurrent = currentFiles.filter(isTarget);

  const originalSet = new Set(filteredAll);
  const currentSet = new Set(filteredCurrent);

  for (const f of filteredCurrent) {
    if (symlinkSet.has(f)) changes.symlinks.push(f);
    else if (!originalSet.has(f)) changes.added.push(f);
  }

  for (const f of filteredAll) {
    if (!currentSet.has(f)) changes.deleted.push(f);
  }

  for (const f of filteredAll) {
    if (!currentSet.has(f) || symlinkSet.has(f)) continue;

    const maskedPath = path.join(maskDir, f);
    const originalPath = path.join(repoPath, f);

    if (!fs.existsSync(originalPath)) continue;

    const maskedBuf = fs.readFileSync(maskedPath);
    const currentHash = crypto.createHash('sha256').update(maskedBuf).digest('hex');
    const savedHash = mapData.fileHashes ? mapData.fileHashes[f] : null;

    if (savedHash && currentHash === savedHash) {
      changes.unchanged++;
      continue;
    }

    const maskedContent = maskedBuf.toString('utf8');
    const originalContent = fs.readFileSync(originalPath, 'utf8');

    if (hasBeenModifiedByAI(f, maskedContent, originalContent, mapData)) {
      changes.modified.push(f);
    } else {
      changes.unchanged++;
    }
  }

  return changes;
}

/**
 * findMaskedDirectory
 */
export function findMaskedDirectory(repoPath: string): string | null {
  const projectName = path.basename(repoPath);
  const conventionDir = path.join(repoPath, `maskedProject_${projectName}`);

  // New layout: maps live in .blinder_maps/<maskDirName>.json
  const mapsDir = path.join(repoPath, '.blinder_maps');
  try {
    // _hook.json belongs to `hook install` (.blinder_shadow), not to a mask copy.
    const mapFiles = fs.readdirSync(mapsDir).filter(f => f.endsWith('.json') && f !== '_hook.json');
    // Prefer the convention-named map when several exist
    const conventionMap = `${path.basename(conventionDir)}.json`;
    mapFiles.sort((a, b) => (a === conventionMap ? -1 : 0) - (b === conventionMap ? -1 : 0));
    for (const mf of mapFiles) {
      // The map records where its copy lives (may be nested or outside the
      // repo, e.g. -o out/masked); the file name is only its basename.
      let dir = path.join(repoPath, mf.slice(0, -'.json'.length));
      try {
        const recorded = (JSON.parse(fs.readFileSync(path.join(mapsDir, mf), 'utf8')) as MaskingMap).maskDir;
        if (typeof recorded === 'string' && recorded) dir = path.resolve(repoPath, recorded);
      } catch { /* unreadable map — fall back to the basename layout */ }
      if (fs.existsSync(dir)) return dir;
    }
  } catch { /* no .blinder_maps dir — fall through to legacy lookup */ }

  if (fs.existsSync(path.join(conventionDir, '.blinder_map.json'))) return conventionDir;

  const legacyDir = path.join(repoPath, '.blinder_masked');
  if (fs.existsSync(path.join(legacyDir, '.blinder_map.json'))) return legacyDir;

  try {
    const entries = fs.readdirSync(repoPath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const candidate = path.join(repoPath, entry.name, '.blinder_map.json');
        if (fs.existsSync(candidate)) return path.join(repoPath, entry.name);
      }
    }
  } catch { /* ignore */ }
  return null;
}
