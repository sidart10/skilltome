import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SecurityReport } from '../components/SecurityScanPanel';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data');
const SUMMARY_PATH = path.join(DATA_DIR, 'security-summary.json');
const REPORTS_DIR = path.join(DATA_DIR, 'security-reports');
const MONOLITHIC_PATH = path.join(DATA_DIR, 'security-reports.json');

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
  if (!fs.existsSync(MONOLITHIC_PATH)) {
    cachedMonolithic = null;
    return null;
  }
  cachedMonolithic = JSON.parse(fs.readFileSync(MONOLITHIC_PATH, 'utf8')) as MonolithicSecurityData;
  return cachedMonolithic;
}

/**
 * Loads the compact `security-summary.json` aggregate payload for `/trust`.
 * Falls back lazily to computing the summary from `security-reports.json` only
 * on clean checkouts that have not yet generated split artifacts.
 */
export function loadSecuritySummary(): SecuritySummary {
  if (cachedSummary) return cachedSummary;
  if (fs.existsSync(SUMMARY_PATH)) {
    cachedSummary = JSON.parse(fs.readFileSync(SUMMARY_PATH, 'utf8')) as SecuritySummary;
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
  if (fs.existsSync(REPORTS_DIR)) {
    const filePath = path.join(REPORTS_DIR, `${id}.json`);
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as SecurityReport;
  }
  const mono = readMonolithicFallback();
  return mono?.reports?.[id] ?? null;
}
