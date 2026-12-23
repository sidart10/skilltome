#!/usr/bin/env node
/**
 * Plans canonical single-object Cloudflare R2 bundle uploads for Phase B scaling (~1,000+ items).
 *
 * Defaults strictly to `--dry-run`. Refuses to execute live uploads unless the owner
 * passes `--confirm-r2-upload` explicitly after approving Workers Paid / R2 activation.
 *
 * Usage:
 *   node packages/catalog/src/r2-sync.js [--catalog <file>] [--bundles <dir>] [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

/**
 * Computes the canonical R2 upload plan mapping local `.skill`/`.zip`/`.mcpb` files
 * to single content-versioned R2 keys (`bundles/<id>/<commit12>.zip|mcpb`).
 */
export function buildR2UploadPlan({ catalog, bundlesDir }) {
  const plan = [];
  const skipped = [];
  const items = Array.isArray(catalog?.items) ? catalog.items : [];

  for (const item of items) {
    if (!item?.id || !SLUG_RE.test(item.id)) continue;
    if (item?.source?.kind === 'remote-mcp') {
      skipped.push({ id: item.id, reason: 'remote-mcp has no downloadable bundle' });
      continue;
    }
    if (item?.source?.kind === 'marketplace-listing') {
      skipped.push({ id: item.id, reason: 'marketplace-listing has no downloadable bundle' });
      continue;
    }

    const commit = typeof item?.source?.commit === 'string' ? item.source.commit.toLowerCase() : '';
    const versionTag = /^[0-9a-f]{12,40}$/.test(commit) ? commit.slice(0, 12) : 'current';

    const skillPath = path.join(bundlesDir, `${item.id}.skill`);
    const zipPath = path.join(bundlesDir, `${item.id}.zip`);
    const localArchive = fs.existsSync(skillPath)
      ? skillPath
      : fs.existsSync(zipPath)
        ? zipPath
        : null;

    if (localArchive) {
      const stat = fs.statSync(localArchive);
      plan.push({
        id: item.id,
        localPath: localArchive,
        r2Key: `bundles/${item.id}/${versionTag}.zip`,
        contentType: 'application/zip',
        bytes: stat.size,
      });
    } else {
      skipped.push({ id: item.id, reason: 'archive file not found locally' });
    }

    if (item.type === 'mcp' && item.install?.mcpbUrl) {
      const mcpbPath = path.join(bundlesDir, `${item.id}.mcpb`);
      if (fs.existsSync(mcpbPath)) {
        plan.push({
          id: item.id,
          localPath: mcpbPath,
          r2Key: `bundles/${item.id}/${versionTag}.mcpb`,
          contentType: 'application/octet-stream',
          bytes: fs.statSync(mcpbPath).size,
        });
      }
    }
  }

  const totalBytes = plan.reduce((sum, entry) => sum + entry.bytes, 0);
  return {
    mode: 'dry-run',
    objectCount: plan.length,
    totalBytes,
    skippedCount: skipped.length,
    plan,
    skipped,
  };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const confirmUpload = process.argv.includes('--confirm-r2-upload');
  const jsonMode = process.argv.includes('--json');

  if (confirmUpload) {
    console.error(
      'Live R2 uploads are owner-gated for Phase B (~1,000+ items). Provision the bucket and upload via /opt/homebrew/bin/wrangler r2 object put as documented in DEPLOY.md.'
    );
    process.exit(1);
  }

  const getArg = (flag, fallback) => {
    const idx = process.argv.indexOf(flag);
    return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
  };

  const catalogPath = path.resolve(getArg('--catalog', path.join(appRoot, 'apps/web/src/data/catalog.json')));
  const bundlesDir = path.resolve(getArg('--bundles', path.join(appRoot, 'apps/web/public/bundles')));
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const result = buildR2UploadPlan({ catalog, bundlesDir });

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `R2 Upload Plan (dry-run only): ${result.objectCount} objects, ${(result.totalBytes / 1024 / 1024).toFixed(2)} MiB (${result.skippedCount} skipped)`
    );
  }
}
