import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tokensCss = fs.readFileSync(path.join(__dirname, '..', 'tokens.css'), 'utf8');
const kitCss = fs.readFileSync(path.join(__dirname, '..', 'kit.css'), 'utf8');

function extractBlock(css, markerRegex) {
  const match = css.match(markerRegex);
  assert.ok(match, `Missing CSS block matching ${markerRegex}`);
  const startIdx = match.index + match[0].length;
  let depth = 1;
  let i = startIdx;
  while (i < css.length && depth > 0) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') depth -= 1;
    i += 1;
  }
  return css.slice(startIdx, i - 1);
}

function parseTokens(blockCss) {
  const cleaned = blockCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const tokens = {};
  const re = /(--fm-[a-z0-9-]+)\s*:\s*([^;]+);/g;
  let m;
  while ((m = re.exec(cleaned)) !== null) {
    tokens[m[1]] = m[2].replace(/\s+/g, ' ').trim();
  }
  return tokens;
}

/**
 * Converts OKLCH(L C H [/ alpha]) to linear sRGB [r, g, b, alpha] in [0, 1].
 */
function parseOklch(str) {
  const m = str.match(/oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)/i);
  assert.ok(m, `Expected OKLCH value, got: ${str}`);
  const L = Number(m[1]);
  const C = Number(m[2]);
  const Hdeg = Number(m[3]);
  const alpha = m[4] === undefined ? 1 : Number(m[4]);

  const H = (Hdeg * Math.PI) / 180;
  const a = C * Math.cos(H);
  const b = C * Math.sin(H);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const r = Math.min(1, Math.max(0, +4.0767416621 * l - 3.3077115913 * m3 + 0.2309699292 * s));
  const g = Math.min(1, Math.max(0, -1.2684380046 * l + 2.6097574011 * m3 - 0.3413193965 * s));
  const bl = Math.min(1, Math.max(0, -0.0041960863 * l - 0.7034186147 * m3 + 1.707614701 * s));

  return { r, g, b: bl, alpha };
}

function linearToSrgb(c) {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Browser-accurate sRGB alpha compositing (fg over opaque bg), inputs & output in linear sRGB.
 */
function compositeOver(fg, bg) {
  const a = fg.alpha;
  const r = srgbToLinear(linearToSrgb(fg.r) * a + linearToSrgb(bg.r) * (1 - a));
  const g = srgbToLinear(linearToSrgb(fg.g) * a + linearToSrgb(bg.g) * (1 - a));
  const b = srgbToLinear(linearToSrgb(fg.b) * a + linearToSrgb(bg.b) * (1 - a));
  return { r, g, b, alpha: 1 };
}

function relativeLuminance(rgb) {
  return 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b;
}

function contrastRatio(fg, bg) {
  const cFg = fg.alpha < 1 ? compositeOver(fg, bg) : fg;
  const l1 = relativeLuminance(cFg);
  const l2 = relativeLuminance(bg);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

describe('@skilltome/design-kit tokens & discipline', () => {
  const lightTokens = parseTokens(extractBlock(tokensCss, /:root\s*\{/));
  const darkAttrTokens = parseTokens(extractBlock(tokensCss, /:root\[data-theme="dark"\]\s*\{/));
  const darkMediaOuter = extractBlock(tokensCss, /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{/);
  const darkMediaTokens = parseTokens(extractBlock(darkMediaOuter, /:root:not\(\[data-theme\]\)\s*\{/));

  it('uses OKLCH exclusively in tokens.css (zero hex, rgb, or hsl literals)', () => {
    const stripped = tokensCss.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(stripped), false, 'Hex literal found in tokens.css');
    assert.equal(/\brgba?\s*\(/i.test(stripped), false, 'rgb/rgba literal found in tokens.css');
    assert.equal(/\bhsla?\s*\(/i.test(stripped), false, 'hsl/hsla literal found in tokens.css');
  });

  it('contains zero raw color literals in kit.css (100% composed from tokens)', () => {
    const stripped = kitCss.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(stripped), false, 'Hex literal found in kit.css');
    assert.equal(/\brgba?\s*\(/i.test(stripped), false, 'rgb/rgba literal found in kit.css');
    assert.equal(/\bhsla?\s*\(/i.test(stripped), false, 'hsl/hsla literal found in kit.css');
    assert.equal(/\boklch\s*\(/i.test(stripped), false, 'Raw oklch() literal found in kit.css');
  });

  it('declares every required floor token category and maintains 1:1 parity across dark theme blocks', () => {
    const requiredBase = [
      '--fm-font-sans',
      '--fm-font-mono',
      '--fm-text-base',
      '--fm-space-4',
      '--fm-radius-control',
      '--fm-radius-plinth',
      '--fm-radius-pill',
      '--fm-control-md',
      '--fm-icon-md',
      '--fm-dur-base',
      '--fm-ease-out',
      '--fm-z-modal',
      '--fm-canvas',
      '--fm-glass',
      '--fm-ink',
      '--fm-ink-secondary',
      '--fm-ink-muted',
      '--fm-action-bg',
      '--fm-action-ink',
      '--fm-safe',
      '--fm-warn',
      '--fm-danger',
      '--fm-shadow-plinth',
    ];
    for (const key of requiredBase) {
      assert.ok(key in lightTokens, `Missing required token ${key} in :root`);
    }

    assert.deepEqual(
      darkMediaTokens,
      darkAttrTokens,
      ':root[data-theme="dark"] and @media (prefers-color-scheme: dark) blocks drifted'
    );
  });

  it('meets WCAG AA / AAA contrast floors across both Light Alabaster and Frosted Obsidian themes', () => {
    const themes = [
      { name: 'light', tokens: lightTokens },
      { name: 'dark', tokens: darkAttrTokens },
    ];

    for (const { name, tokens } of themes) {
      const canvas = parseOklch(tokens['--fm-canvas']);
      const glass = compositeOver(parseOklch(tokens['--fm-glass']), canvas);
      const glassStrong = compositeOver(parseOklch(tokens['--fm-glass-strong']), canvas);
      const ink = parseOklch(tokens['--fm-ink']);
      const inkSec = parseOklch(tokens['--fm-ink-secondary']);
      const inkMuted = parseOklch(tokens['--fm-ink-muted']);
      const actionBg = parseOklch(tokens['--fm-action-bg']);
      const actionInk = parseOklch(tokens['--fm-action-ink']);
      const safe = parseOklch(tokens['--fm-safe']);

      const inkVsCanvas = contrastRatio(ink, canvas);
      const secVsGlass = contrastRatio(inkSec, glass);
      const mutedVsGlassStrong = contrastRatio(inkMuted, glassStrong);
      const actionContrast = contrastRatio(actionInk, actionBg);
      const safeVsGlass = contrastRatio(safe, glass);

      assert.ok(inkVsCanvas >= 7.0, `${name}: primary ink vs canvas ${inkVsCanvas.toFixed(2)} < 7.0`);
      assert.ok(secVsGlass >= 4.5, `${name}: secondary ink vs glass ${secVsGlass.toFixed(2)} < 4.5`);
      assert.ok(mutedVsGlassStrong >= 4.5, `${name}: muted ink vs glass-strong ${mutedVsGlassStrong.toFixed(2)} < 4.5`);
      assert.ok(actionContrast >= 7.0, `${name}: action ink vs action bg ${actionContrast.toFixed(2)} < 7.0`);
      assert.ok(safeVsGlass >= 4.5, `${name}: safe indicator vs glass ${safeVsGlass.toFixed(2)} < 4.5`);
    }
  });
});
