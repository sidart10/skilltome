import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BUNDLES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../public/bundles'
);

const cache = new Map<string, boolean>();

/**
 * Build-time helper for Astro pages when `catalog.json` omits explicit `install.hasSkillMd`.
 * Inspects the compiled `.skill` archive to ensure we never advertise `.skill` for items
 * without a `SKILL.md` entry.
 */
export function resolveBuildTimeHasSkillMd(item: {
  id: string;
  type: string;
  install?: { hasSkillMd?: boolean };
}): boolean {
  if (item.type === 'mcp') return false;
  if (typeof item.install?.hasSkillMd === 'boolean') return item.install.hasSkillMd;
  if (!/^[a-z0-9-]+$/i.test(item.id)) return false;

  const cached = cache.get(item.id);
  if (cached !== undefined) return cached;

  const skillPath = path.join(BUNDLES_DIR, `${item.id}.skill`);
  let has = false;
  if (fs.existsSync(skillPath)) {
    try {
      const listing = execFileSync('unzip', ['-Z1', skillPath], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      has = listing.split(/\r?\n/).some((line) => {
        const clean = line.trim();
        return clean === 'SKILL.md' || clean.endsWith('/SKILL.md');
      });
    } catch {
      has = false;
    }
  }
  cache.set(item.id, has);
  return has;
}
