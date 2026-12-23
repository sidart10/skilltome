import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function resolveBundlesDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../../public/bundles'),
    path.resolve(process.cwd(), 'public/bundles'),
    path.resolve(process.cwd(), 'apps/web/public/bundles'),
  ];

  let dir = here;
  for (let i = 0; i < 6; i += 1) {
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
    candidates.push(path.join(dir, 'public/bundles'));
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      return candidate;
    }
  }

  return candidates[0];
}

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

  const skillPath = path.join(resolveBundlesDir(), `${item.id}.skill`);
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
