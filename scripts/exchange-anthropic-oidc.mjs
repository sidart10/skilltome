#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_ANTHROPIC_OIDC_AUDIENCE,
  exchangeAnthropicOidcToken,
} from '../packages/inspector/src/oidc.js';

function parseArgs(argv) {
  let outFile = '';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out-file') {
      outFile = String(argv[i + 1] || '').trim();
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${argv[i]}`);
    }
  }
  if (!outFile) {
    throw new Error('Usage: node scripts/exchange-anthropic-oidc.mjs --out-file <path>');
  }
  return { outFile };
}

function assertSafeOutFile(outFile) {
  const resolved = path.resolve(outFile);
  for (const envName of ['GITHUB_ENV', 'GITHUB_OUTPUT']) {
    const blocked = process.env[envName];
    if (blocked && path.resolve(blocked) === resolved) {
      throw new Error(`Refusing to write OAuth token to ${envName}`);
    }
  }
  try {
    const st = fs.lstatSync(resolved);
    if (st.isSymbolicLink()) {
      throw new Error('Refusing to write OAuth token through a symlink');
    }
    if (!st.isFile()) {
      throw new Error('Output path must be a regular file');
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  return resolved;
}

function writeSecretFile(resolvedPath, secret) {
  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_TRUNC |
    (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(resolvedPath, flags, 0o600);
  try {
    fs.writeFileSync(fd, `${secret}\n`, 'utf8');
    fs.fchmodSync(fd, 0o600);
  } finally {
    fs.closeSync(fd);
  }
}

async function main() {
  const { outFile } = parseArgs(process.argv.slice(2));
  const resolvedOut = assertSafeOutFile(outFile);

  const result = await exchangeAnthropicOidcToken({
    idTokenRequestUrl: process.env.ACTIONS_ID_TOKEN_REQUEST_URL,
    idTokenRequestToken: process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
    organizationId: process.env.ANTHROPIC_ORGANIZATION_ID,
    federationRuleId: process.env.ANTHROPIC_FEDERATION_RULE_ID,
    serviceAccountId: process.env.ANTHROPIC_SERVICE_ACCOUNT_ID,
    workspaceId: process.env.ANTHROPIC_WORKSPACE_ID,
    audience: process.env.ANTHROPIC_OIDC_AUDIENCE || DEFAULT_ANTHROPIC_OIDC_AUDIENCE,
  });

  // Mask immediately in GitHub Actions logs before any subsequent step can touch it.
  process.stdout.write(`::add-mask::${result.accessToken}\n`);
  writeSecretFile(resolvedOut, result.accessToken);
  process.stderr.write(
    `[skilltome-oidc] Exchanged GitHub OIDC JWT for Anthropic ${result.tokenType} token (prefix=${result.accessToken.slice(0, 12)}..., expires_in=${result.expiresIn ?? 'unknown'}s)\n`
  );
}

main().catch((err) => {
  process.stderr.write(`[skilltome-oidc] ${err?.message || 'OIDC token exchange failed'}\n`);
  process.exit(1);
});
