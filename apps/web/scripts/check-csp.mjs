#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../dist');
const headersPath = path.join(distDir, '_headers');

if (!fs.existsSync(distDir) || !fs.existsSync(headersPath)) {
  console.error('Missing dist/ or dist/_headers. Run astro build first.');
  process.exit(1);
}

const headersText = fs.readFileSync(headersPath, 'utf8');
const cspMatch = headersText.match(/^\s*Content-Security-Policy:\s*(.+)$/m);
if (!cspMatch) {
  console.error('Missing Content-Security-Policy header in dist/_headers.');
  process.exit(1);
}

const scriptSrcMatch = cspMatch[1].match(/(?:^|;\s*)script-src\s+([^;]+)/i);
if (!scriptSrcMatch) {
  console.error('Missing script-src directive in Content-Security-Policy.');
  process.exit(1);
}

const allowedHashes = new Set(
  Array.from(scriptSrcMatch[1].matchAll(/'(sha256-[A-Za-z0-9+/=]+)'/g), (m) => m[1])
);

function walkHtml(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkHtml(full));
    else if (entry.name.endsWith('.html')) files.push(full);
  }
  return files;
}

const htmlFiles = walkHtml(distDir);
if (htmlFiles.length === 0) {
  console.error('No HTML files found in dist/.');
  process.exit(1);
}

const seenHashes = new Map();
for (const file of htmlFiles) {
  const html = fs.readFileSync(file, 'utf8');
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = match[1] || '';
    const body = match[2] || '';
    if (/\bsrc\s*=/i.test(attrs)) continue;
    if (/\btype\s*=\s*["']application\/ld\+json["']/i.test(attrs)) continue;
    if (!body.trim()) continue;
    const hash = `sha256-${crypto.createHash('sha256').update(body, 'utf8').digest('base64')}`;
    if (!seenHashes.has(hash)) {
      seenHashes.set(hash, path.relative(distDir, file));
    }
  }
}

const missing = [];
for (const [hash, sampleFile] of seenHashes) {
  if (!allowedHashes.has(hash)) {
    missing.push(`${hash} (first seen in ${sampleFile})`);
  }
}

if (missing.length > 0) {
  console.error('Inline <script> hash(es) missing from dist/_headers Content-Security-Policy script-src:');
  for (const entry of missing) {
    console.error(`  - '${entry}'`);
  }
  process.exit(1);
}

console.log(
  `CSP check passed: ${seenHashes.size} unique inline script hash(es) verified across ${htmlFiles.length} HTML files.`
);
