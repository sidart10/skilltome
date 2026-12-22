#!/usr/bin/env node
/**
 * Checks every pinned pointer manifest in `registry/` against the upstream
 * GitHub repository's default-branch HEAD commit SHA.
 *
 * Read-only: never modifies manifests or auto-merges upstream changes.
 *
 * Usage:
 *   node packages/catalog/src/check-outdated.js [--json] [--registry <dir>] [--markdown-out <file>] [--count-out <file>]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRegistryManifests } from './compile.js';

export const OUTDATED_MARKER = '<!-- skilltome-upstream-outdated:v1 -->';

function getGitHubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  try {
    return execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return '';
  }
}

function escapeMarkdownCell(value) {
  return String(value ?? '')
    .replace(/[\r\n\t\x00-\x1f\x7f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/!/g, '\\!')
    .replace(/@(?=[A-Za-z0-9_])/g, '@\u200b')
    .replace(/\s+/g, ' ')
    .trim();
}

function isValidRepo(repo) {
  return typeof repo === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/.test(repo);
}

function isSha40(sha) {
  return typeof sha === 'string' && /^[0-9a-f]{40}$/i.test(sha);
}

async function fetchJson(url, { fetchImpl, headers }) {
  const res = await fetchImpl(url, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

/**
 * Checks all manifests in `registryDir` against upstream GitHub default-branch HEAD SHAs.
 * Deduplicates API calls by lowercase `owner/repo`.
 */
export async function checkUpstreamDrift({
  registryDir,
  fetchImpl = globalThis.fetch,
  token = getGitHubToken(),
  concurrency = 6,
} = {}) {
  const entries = loadRegistryManifests(registryDir);
  const headers = {
    'User-Agent': 'skilltome-upstream-drift-checker/1.0',
    Accept: 'application/vnd.github+json',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const reposByKey = new Map();
  for (const { manifest } of entries) {
    const repo = manifest?.source?.repo;
    if (!isValidRepo(repo)) continue;
    const key = repo.toLowerCase();
    if (!reposByKey.has(key)) reposByKey.set(key, repo);
  }

  const headByKey = new Map();
  const errors = [];
  const repoList = [...reposByKey.entries()];

  for (let i = 0; i < repoList.length; i += concurrency) {
    const batch = repoList.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async ([key, repo]) => {
        try {
          const info = await fetchJson(`https://api.github.com/repos/${repo}`, { fetchImpl, headers });
          const defaultBranch = typeof info?.default_branch === 'string' && info.default_branch
            ? info.default_branch
            : 'main';
          const commit = await fetchJson(
            `https://api.github.com/repos/${repo}/commits/${encodeURIComponent(defaultBranch)}`,
            { fetchImpl, headers }
          );
          if (!isSha40(commit?.sha)) {
            throw new Error(`Invalid HEAD SHA returned for ${repo}@${defaultBranch}`);
          }
          headByKey.set(key, {
            repo,
            defaultBranch,
            head: commit.sha.toLowerCase(),
          });
        } catch (err) {
          errors.push({
            repo,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })
    );
  }

  const outdated = [];
  let upToDateCount = 0;
  let skippedCount = 0;

  for (const { manifest } of entries) {
    const repo = manifest?.source?.repo;
    const pinned = typeof manifest?.source?.commit === 'string'
      ? manifest.source.commit.toLowerCase()
      : '';
    if (!isValidRepo(repo) || !isSha40(pinned)) {
      skippedCount += 1;
      continue;
    }
    const upstream = headByKey.get(repo.toLowerCase());
    if (!upstream) {
      skippedCount += 1;
      continue;
    }
    if (upstream.head === pinned) {
      upToDateCount += 1;
      continue;
    }
    outdated.push({
      id: manifest.id,
      type: manifest.type,
      repo,
      path: manifest.source.path || '',
      defaultBranch: upstream.defaultBranch,
      pinned,
      head: upstream.head,
      compareUrl: `https://github.com/${repo}/compare/${pinned}...${upstream.head}`,
    });
  }

  outdated.sort((a, b) => a.repo.localeCompare(b.repo) || a.id.localeCompare(b.id));
  errors.sort((a, b) => a.repo.localeCompare(b.repo));

  return {
    checkedAt: new Date().toISOString(),
    totalManifests: entries.length,
    uniqueRepos: repoList.length,
    upToDateCount,
    skippedCount,
    outdatedCount: outdated.length,
    outdated,
    errors,
  };
}

/**
 * Formats drift check results as safe, escaped Markdown with an idempotent marker.
 */
export function formatOutdatedMarkdown(result) {
  const lines = [
    OUTDATED_MARKER,
    `## Upstream abilities with newer commits: ${result.outdatedCount}`,
    '',
    `Checked **${result.totalManifests}** pinned manifests across **${result.uniqueRepos}** repositories (${result.upToDateCount} up to date, ${result.skippedCount} skipped, ${result.errors.length} unreachable).`,
    '',
  ];

  if (result.outdated.length > 0) {
    lines.push('| Ability | Type | Repo | Pinned | Upstream HEAD | Compare |');
    lines.push('|---|---|---|---|---|---|');
    for (const item of result.outdated) {
      lines.push(
        `| \`${escapeMarkdownCell(item.id)}\` | ${escapeMarkdownCell(item.type)} | ${escapeMarkdownCell(item.repo)} | \`${item.pinned.slice(0, 7)}\` | \`${item.head.slice(0, 7)}\` | [diff](${item.compareUrl}) |`
      );
    }
    lines.push('');
    lines.push(
      'Review the compare links for changes affecting each manifest path and license, then bump `source.commit` in a PR so `inspect-pr.yml` re-runs SkillSpector and Stage 2 checks.'
    );
  } else {
    lines.push('All reachable manifests match their upstream default-branch HEAD commit.');
  }

  if (result.errors.length > 0) {
    lines.push('');
    lines.push(`### Unreachable Repositories (${result.errors.length})`);
    lines.push('');
    for (const err of result.errors) {
      lines.push(`- ${escapeMarkdownCell(err.repo)}: ${escapeMarkdownCell(err.error)}`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

function getArg(flag, fallback = null) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const registryDir = path.resolve(getArg('--registry', path.join(appRoot, 'registry')));
  const jsonMode = process.argv.includes('--json');
  const markdownOut = getArg('--markdown-out', null);
  const countOut = getArg('--count-out', null);

  checkUpstreamDrift({ registryDir })
    .then((result) => {
      const md = formatOutdatedMarkdown(result);
      if (markdownOut) {
        fs.mkdirSync(path.dirname(path.resolve(markdownOut)), { recursive: true });
        fs.writeFileSync(markdownOut, md, 'utf8');
      }
      if (countOut) {
        fs.mkdirSync(path.dirname(path.resolve(countOut)), { recursive: true });
        fs.writeFileSync(countOut, `${result.outdatedCount}\n`, 'utf8');
      }
      if (jsonMode) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        process.stdout.write(md);
      }
    })
    .catch((err) => {
      console.error(`Upstream drift check failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    });
}
