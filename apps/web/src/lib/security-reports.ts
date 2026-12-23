import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SecurityReport } from '../components/SecurityScanPanel';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

function hasSecurityArtifacts(dir: string): boolean {
  return (
    fs.existsSync(path.join(dir, 'security-summary.json')) ||
    fs.existsSync(path.join(dir, 'security-reports.json')) ||
    fs.existsSync(path.join(dir, 'security-reports'))
  );
}

/**
 * Resolves `apps/web/src/data` reliably across both source execution and Astro's
 * bundled Vite `dist/chunks/` output.
 */
export function resolveDataDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../data'),
    path.resolve(process.cwd(), 'src/data'),
    path.resolve(process.cwd(), 'apps/web/src/data'),
  ];

  let dir = here;
  for (let i = 0; i < 6; i += 1) {
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
    candidates.push(path.join(dir, 'src/data'));
  }

  for (const candidate of candidates) {
    if (hasSecurityArtifacts(candidate)) return candidate;
  }

  return candidates[0];
}

export interface SecuritySummary {
  generatedAt: string;
  scannerVersion: string;
  totalScanned: number;
  cleanCount: number;
  observedCount: number;
  maxRisk: number;
  criticalOverallCount: number;
  highOverallCount: number;
  highObsCount: number;
  abilitiesWithHighObs: number;
  categoryTotals: Array<{ name: string; count: number }>;
  sampleId: string | null;
  sampleReport: SecurityReport | null;
}

interface MonolithicSecurityData {
  generatedAt?: string;
  scannerVersion?: string;
  totalScanned?: number;
  cleanCount?: number;
  observedCount?: number;
  maxRisk?: number;
  categoryTotals?: Array<{ name: string; count: number }>;
  reports?: Record<string, SecurityReport>;
}

let cachedMonolithic: MonolithicSecurityData | null | undefined;
let cachedSummary: SecuritySummary | null = null;

function readMonolithicFallback(): MonolithicSecurityData | null {
  if (cachedMonolithic !== undefined) return cachedMonolithic;
  const monolithicPath = path.join(resolveDataDir(), 'security-reports.json');
  if (!fs.existsSync(monolithicPath)) {
    cachedMonolithic = null;
    return null;
  }
  cachedMonolithic = JSON.parse(fs.readFileSync(monolithicPath, 'utf8')) as MonolithicSecurityData;
  return cachedMonolithic;
}

/**
 * Loads the compact `security-summary.json` aggregate payload for `/trust`.
 * Falls back lazily to computing the summary from `security-reports.json` only
 * on clean checkouts that have not yet generated split artifacts.
 */
export function loadSecuritySummary(): SecuritySummary {
  if (cachedSummary) return cachedSummary;
  const summaryPath = path.join(resolveDataDir(), 'security-summary.json');
  if (fs.existsSync(summaryPath)) {
    cachedSummary = JSON.parse(fs.readFileSync(summaryPath, 'utf8')) as SecuritySummary;
    return cachedSummary;
  }

  const mono = readMonolithicFallback();
  const reports = mono?.reports ?? {};
  const entries = Object.entries(reports);
  const allReports = entries.map(([, r]) => r);
  const criticalOverallCount = allReports.filter((r) => String(r?.severity).toUpperCase() === 'CRITICAL').length;
  const highOverallCount = allReports.filter((r) => String(r?.severity).toUpperCase() === 'HIGH').length;
  const highObsCount = allReports.reduce(
    (sum, r) => sum + (r?.observations ?? []).filter((o) => String(o?.severity).toLowerCase() === 'high').length,
    0
  );
  const abilitiesWithHighObs = allReports.filter((r) =>
    (r?.observations ?? []).some((o) => String(o?.severity).toLowerCase() === 'high')
  ).length;
  const sampleEntry =
    entries.find(([, r]) => (r?.observationCount ?? 0) > 0 && (r?.observations?.[0]?.snippet?.length ?? 0) > 0) ??
    entries.find(([, r]) => (r?.observationCount ?? 0) > 0) ??
    entries[0] ??
    null;

  cachedSummary = {
    generatedAt: mono?.generatedAt ?? '',
    scannerVersion: mono?.scannerVersion ?? '2.12.0',
    totalScanned: mono?.totalScanned ?? entries.length,
    cleanCount: mono?.cleanCount ?? 0,
    observedCount: mono?.observedCount ?? 0,
    maxRisk: mono?.maxRisk ?? 0,
    criticalOverallCount,
    highOverallCount,
    highObsCount,
    abilitiesWithHighObs,
    categoryTotals: mono?.categoryTotals ?? [],
    sampleId: sampleEntry ? sampleEntry[0] : null,
    sampleReport: sampleEntry ? sampleEntry[1] : null,
  };
  return cachedSummary;
}

/**
 * Loads one ability's SkillSpector report in O(1) from `security-reports/<id>.json`.
 * Falls back lazily to `security-reports.json` only if the split directory does not exist.
 */
export function loadSecurityReportById(id: string): SecurityReport | null {
  if (typeof id !== 'string' || !SLUG_RE.test(id)) return null;
  const reportsDir = path.join(resolveDataDir(), 'security-reports');
  if (fs.existsSync(reportsDir)) {
    const filePath = path.join(reportsDir, `${id}.json`);
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as SecurityReport;
  }
  const mono = readMonolithicFallback();
  return mono?.reports?.[id] ?? null;
}
