import type { Profile } from './types';

export function formatDisplayPath(p?: string): string {
  if (!p) return '';
  if (/^\\\\\?\\UNC\\/i.test(p)) {
    return `\\\\${p.slice(8)}`;
  }
  if (p.startsWith('\\\\?\\')) {
    return p.slice(4);
  }
  return p;
}

export function formatVersionLabel(idOrTag?: string): string {
  const raw = (idOrTag || '').trim();
  if (!raw) return '';
  const withoutEngine = raw.replace(/^camouwolf-/i, '');
  const withoutV = withoutEngine.replace(/^v+(?=\d|[._-]|$)/i, '');
  if (!withoutV) return '';
  if (/^\d/.test(withoutV) || /^v+(?=\d|[._-])/i.test(withoutEngine)) {
    return `v${withoutV}`;
  }
  return withoutEngine;
}

export function engineLabel(engine?: string): string {
  return engine === 'camouwolf' ? 'Camouwolf' : 'Camoucat';
}

export function maskServerString(server?: string): string {
  if (!server) return '';
  const atIdx = server.lastIndexOf('@');
  if (atIdx === -1) return server;
  const authPart = server.slice(0, atIdx);
  const hostPart = server.slice(atIdx + 1);
  const schemeIdx = authPart.indexOf('://');
  if (schemeIdx !== -1) {
    const scheme = authPart.slice(0, schemeIdx);
    return `${scheme}://***@${hostPart}`;
  }
  return `***@${hostPart}`;
}

export function extractGroupsAndTags(
  profiles: Profile[],
  locale?: string,
): { groups: string[]; tags: string[] } {
  const groupSet = new Set<string>();
  const tagSet = new Set<string>();
  for (const p of profiles) {
    const g = (p.group || '').trim();
    if (g) groupSet.add(g);
    for (const tag of p.tags || []) {
      const clean = tag.trim();
      if (clean) tagSet.add(clean);
    }
  }
  const groups = Array.from(groupSet).sort((a, b) => a.localeCompare(b, locale));
  const tags = Array.from(tagSet).sort((a, b) => a.localeCompare(b, locale));
  return { groups, tags };
}

const ALLOWED_BROWSER_SCHEMES = new Set([
  'http:',
  'https:',
  'about:',
  'file:',
  'ws:',
  'wss:',
  'data:',
  'blob:',
]);
const BARE_SCHEME_PREFIXES = ['about:', 'data:', 'blob:', 'file:'];

export function validateBrowserUrl(
  raw: string,
): { ok: true; value: string } | { ok: false; reason: 'empty' | 'prefix' | 'invalid' | 'scheme' } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: 'empty' };
  if (trimmed.startsWith('-')) return { ok: false, reason: 'prefix' };
  const candidate =
    !trimmed.includes('://') && !BARE_SCHEME_PREFIXES.some((p) => trimmed.startsWith(p))
      ? `https://${trimmed}`
      : trimmed;
  try {
    const parsed = new URL(candidate);
    if (!ALLOWED_BROWSER_SCHEMES.has(parsed.protocol.toLowerCase())) {
      return { ok: false, reason: 'scheme' };
    }
    return { ok: true, value: candidate };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}
