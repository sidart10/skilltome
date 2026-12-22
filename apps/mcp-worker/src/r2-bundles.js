const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const ALLOWED_EXTS = new Set(['skill', 'zip', 'mcpb']);
const SHA12_RE = /^[0-9a-f]{12}$/;

/**
 * Returns true ONLY when the maintainer explicitly enables Phase B R2 bundle serving
 * (`ENABLE_R2_BUNDLES === "true"`) AND a Cloudflare R2 bucket binding is attached.
 */
export function isR2BundlesEnabled(env) {
  if (String(env?.ENABLE_R2_BUNDLES ?? '').trim().toLowerCase() !== 'true') {
    return false;
  }
  const bucket = env?.BUNDLES_BUCKET;
  return Boolean(bucket && typeof bucket.get === 'function' && typeof bucket.head === 'function');
}

/**
 * Resolves the canonical single-object R2 key for an ability download.
 * Both `.skill` and `.zip` requests map to ONE canonical `.zip` archive object
 * (cutting storage and upload count in half); `.mcpb` maps to its own archive key.
 */
export function resolveR2BundleKey(item, ext) {
  const id = typeof item?.id === 'string' ? item.id.trim() : '';
  if (!SLUG_RE.test(id)) return null;
  if (!ALLOWED_EXTS.has(ext)) return null;
  const commit = typeof item?.source?.commit === 'string' ? item.source.commit.toLowerCase() : '';
  const versionTag = /^[0-9a-f]{12,40}$/.test(commit) && SHA12_RE.test(commit.slice(0, 12))
    ? commit.slice(0, 12)
    : 'current';
  const storedExt = ext === 'mcpb' ? 'mcpb' : 'zip';
  return `bundles/${id}/${versionTag}.${storedExt}`;
}

function matchesIfNoneMatch(headerVal, etag) {
  if (!headerVal || !etag) return false;
  const target = String(etag).trim().replace(/^W\//i, '');
  return String(headerVal)
    .split(',')
    .map((part) => part.trim().replace(/^W\//i, ''))
    .some((candidate) => candidate === '*' || candidate === target);
}

/**
 * Serves a downloadable `.skill`, `.zip`, or `.mcpb` archive from Cloudflare R2.
 * Must be invoked strictly AFTER lifecycle suppression (`quarantined`/`removed`/`tombstoned`).
 */
export async function serveR2Bundle(
  request,
  env,
  { item, id, ext, corsHeaders = {}, securityHeaders = {} }
) {
  const isHead = request.method === 'HEAD';
  if (!SLUG_RE.test(id) || !ALLOWED_EXTS.has(ext)) {
    return new Response(isHead ? null : JSON.stringify({ error: 'Invalid bundle request' }), {
      status: 400,
      headers: {
        ...securityHeaders,
        ...corsHeaders,
        'content-type': 'application/json; charset=utf-8',
      },
    });
  }

  // Enforce archive extension contract: never serve `.skill` for MCPs or non-SKILL.md abilities
  if (ext === 'skill' && (item?.type === 'mcp' || item?.install?.hasSkillMd === false)) {
    return new Response(isHead ? null : JSON.stringify({ error: 'No .skill bundle is available for this ability' }), {
      status: 404,
      headers: {
        ...securityHeaders,
        ...corsHeaders,
        'content-type': 'application/json; charset=utf-8',
      },
    });
  }
  if (ext === 'mcpb' && (item?.type !== 'mcp' || !item?.install?.mcpbUrl)) {
    return new Response(isHead ? null : JSON.stringify({ error: 'No .mcpb bundle is available for this ability' }), {
      status: 404,
      headers: {
        ...securityHeaders,
        ...corsHeaders,
        'content-type': 'application/json; charset=utf-8',
      },
    });
  }

  const key = resolveR2BundleKey(item, ext);
  if (!key) {
    return new Response(isHead ? null : JSON.stringify({ error: 'Bundle key could not be resolved' }), {
      status: 404,
      headers: {
        ...securityHeaders,
        ...corsHeaders,
        'content-type': 'application/json; charset=utf-8',
      },
    });
  }

  const bucket = env.BUNDLES_BUCKET;
  const obj = isHead ? await bucket.head(key) : await bucket.get(key);
  if (!obj) {
    return new Response(isHead ? null : JSON.stringify({ error: 'Bundle not found in R2' }), {
      status: 404,
      headers: {
        ...securityHeaders,
        ...corsHeaders,
        'content-type': 'application/json; charset=utf-8',
      },
    });
  }

  const etag = obj.httpEtag || (obj.etag ? `"${obj.etag}"` : null);
  const contentType = ext === 'mcpb' ? 'application/octet-stream' : 'application/zip';
  const baseHeaders = {
    ...securityHeaders,
    ...corsHeaders,
    'content-type': contentType,
    'content-disposition': `attachment; filename="${id}.${ext}"`,
    'cache-control': 'public, max-age=15, must-revalidate',
    'x-skilltome-storage': 'r2',
    ...(etag ? { etag } : {}),
    ...(typeof obj.size === 'number' ? { 'content-length': String(obj.size) } : {}),
  };

  if (etag && matchesIfNoneMatch(request.headers.get('if-none-match'), etag)) {
    return new Response(null, { status: 304, headers: baseHeaders });
  }

  if (isHead) {
    return new Response(null, { status: 200, headers: baseHeaders });
  }

  return new Response(obj.body, { status: 200, headers: baseHeaders });
}
