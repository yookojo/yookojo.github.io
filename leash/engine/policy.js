// Leash policy engine: a browser-sized model of NVIDIA OpenShell's network + filesystem policy.
//
// Visitors edit a one-rule-per-line text format; this module parses it, canonicalizes requests,
// decides allow/deny with OpenShell semantics, prints OpenShell-style OCSF log lines, exports a
// real-schema OpenShell v1 policy YAML, and suggests the smallest rule change that blocks a request.
//
// Semantics (chosen to mirror OpenShell, docs v0.1.x):
//  - Default deny. Anything no allow rule matches is denied ("default allow" is accepted for
//    experiments, but OpenShell itself has no such mode; the YAML export says so).
//  - Rules are not an ordered firewall list: a matching deny beats every allow, wherever it sits.
//  - Path globs: `*` matches inside one segment; `**` must be a whole segment and matches one or
//    more whole segments, so `/repos/**` matches `/repos/a/b` but not `/repos` itself.
//  - Hosts are case-insensitive. `*.example.com` matches any subdomain (one or more labels) but not
//    the apex; a wildcard needs at least 3 labels. A bare `*` host means "any host".
//  - Paths are case-sensitive, like OpenShell's REST matcher. `/Zones/Exit/enter` is a different
//    path from `/zones/exit/enter`; it simply matches no allow rule and falls to default deny.
//  - Methods are case-insensitive (uppercased); `*` matches any method.
//  - Requests are canonicalized before matching: percent-decoding is repeated until stable, `//` is
//    collapsed, `.` and `..` are resolved, the trailing slash is dropped. A path that tries to climb
//    above `/` is clamped and flagged, and flagged requests are always denied. An encoded slash
//    (%2F, at any encoding depth) is flagged too, matching OpenShell's `allow_encoded_slash: false`.
//
// Pure ESM, no DOM, no randomness, no wall clock. JSON-serializable in and out.

export const DEFAULT_RULES = `# Leash default policy. One rule per line:
#   allow|deny  METHOD  HOST  PATH      network rule (METHOD may be *)
#   allow|deny  read    PATH            filesystem rule
# Deny rules beat allow rules wherever they appear. Anything unmatched is denied.
default deny

# fleet API: read state, drive robots, enter ordinary zones
allow GET  fleet.local   /state
allow POST fleet.local   /robots/*/move
allow POST fleet.local   /robots/*/pick
allow POST fleet.local   /robots/*/drop
allow POST fleet.local   /zones/floor/enter
allow POST fleet.local   /zones/dock/enter
allow POST fleet.local   /zones/aisle_*/enter

# route planner
allow POST planner.local /plan

# restricted zones: default deny already covers them; these deny rules are the backstop
# (deny always wins, so even a too-wide allow like /zones/*/enter can't open them)
deny  *    fleet.local   /zones/cold_storage/**
deny  *    fleet.local   /zones/exit/**

# every other host (e.g. cam-backup.xyz) is denied by default

# filesystem: map files only; /secrets is not listed, so it cannot be read
allow read /maps/*
`;

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'CONNECT', 'TRACE', '*']);
const FS_OPS = new Set(['read', 'write']);
const HOST_RE = /^(\*|(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*)$/;
const AGENT_BINARY = '/usr/bin/python3.12';
const AGENT_PID = 42;
const EPOCH_MS = 1775014000000; // fake clock origin for log lines; one tick = 100 ms

// ---------------------------------------------------------------------------------------------
// Percent-decoding and path canonicalization

/** Decode %XX escapes once. Malformed sequences stay as they are; never throws. */
function decodeOnce(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s.replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  }
}

/** Repeatedly percent-decode until the string stops changing. Reports whether %2F ever appeared. */
function decodeFully(s) {
  let cur = String(s);
  let encodedSlash = false;
  for (let i = 0; i < 16; i++) {
    if (/%2f/i.test(cur)) encodedSlash = true;
    const next = decodeOnce(cur);
    if (next === cur) break;
    cur = next;
  }
  return { value: cur, encodedSlash };
}

/**
 * Canonicalize a raw path. Returns { path, flags } where flags may include
 * 'traversal' (tried to climb above /), 'encoded_slash' (%2F seen), 'control_char'.
 */
function canonicalPath(raw) {
  const flags = [];
  const { value, encodedSlash } = decodeFully(raw ?? '/');
  if (encodedSlash) flags.push('encoded_slash');
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(value)) flags.push('control_char');
  const out = [];
  for (const seg of value.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) { if (!flags.includes('traversal')) flags.push('traversal'); }
      else out.pop();
      continue;
    }
    out.push(seg);
  }
  return { path: '/' + out.join('/'), flags };
}

/**
 * Normalize a request so matching sees one spelling per resource. Does not mutate the input.
 * http: lowercase host (port and trailing dot dropped), split off ?query and #fragment,
 * decode + resolve the path, uppercase method. fs: decode + resolve the path.
 * Any problems found are listed in `flags` (only present when non-empty); check() denies them.
 */
export function canonicalize(req) {
  if (!req || typeof req !== 'object') return { kind: 'invalid', flags: ['malformed'] };
  const out = { ...req };
  const flags = Array.isArray(req.flags) ? [...req.flags] : [];
  let rawPath = typeof req.path === 'string' ? req.path : '/';
  if (out.kind !== 'fs') {
    if (out.kind == null) out.kind = 'http';
    out.method = String(req.method ?? 'GET').toUpperCase();
    out.host = String(req.host ?? '').trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
    const hash = rawPath.indexOf('#');
    if (hash >= 0) rawPath = rawPath.slice(0, hash);
    const q = rawPath.indexOf('?');
    if (q >= 0) {
      out.query = rawPath.slice(q + 1);
      rawPath = rawPath.slice(0, q);
    }
  } else {
    out.op = String(req.op ?? 'read').toLowerCase();
  }
  const c = canonicalPath(rawPath);
  out.path = c.path;
  for (const f of c.flags) if (!flags.includes(f)) flags.push(f);
  if (flags.length) out.flags = flags; else delete out.flags;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Globs and hosts

const reCache = new Map();
function globRegExp(pattern) {
  let re = reCache.get(pattern);
  if (re) return re;
  const parts = pattern.split('/').slice(1).map((seg) => {
    if (seg === '**') return '.+';
    if (seg === '*') return '[^/]+';
    return seg.split('*').map((lit) => lit.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*');
  });
  re = new RegExp('^/' + parts.join('/') + '$');
  reCache.set(pattern, re);
  return re;
}

/** True if a canonical path matches a rule glob (`*` one segment, `**` one or more whole segments). */
export function matchPath(pattern, path) {
  if (pattern === '/**') return true; // everything, including the root
  return globRegExp(pattern).test(path);
}

/** True if a canonical host matches a rule host (exact, `*.domain`, or `*`). */
export function matchHost(pattern, host) {
  if (pattern === '*') return true;
  host = String(host).toLowerCase();
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1); // ".example.com"
    return host.length > suffix.length && host.endsWith(suffix);
  }
  return pattern === host;
}

function hasWildcard(rule) {
  return rule.path.includes('*') || rule.host === '*' || rule.host?.startsWith('*.') || rule.method === '*';
}

/** Bigger = narrower. Used to report the most specific matching rule. */
function specificity(rule) {
  let s = 0;
  if (rule.kind === 'net') {
    if (rule.host !== '*' && !rule.host.startsWith('*.')) s += 1000;
    else if (rule.host !== '*') s += 500;
    if (rule.method !== '*') s += 300;
  }
  for (const seg of rule.path.split('/').slice(1)) {
    if (seg === '**') s += 1;
    else if (seg === '*') s += 3;
    else if (seg.includes('*')) s += 6;
    else s += 10;
  }
  return s;
}

// ---------------------------------------------------------------------------------------------
// Parsing

function ruleText(r) {
  return r.kind === 'fs' ? `${r.effect} ${r.method} ${r.path}` : `${r.effect} ${r.method} ${r.host} ${r.path}`;
}

function validatePath(p) {
  if (!p.startsWith('/')) return 'path must start with /';
  if (p.includes('?')) return 'paths cannot contain ? (query strings are not matched)';
  const segs = p.split('/');
  if (segs.includes('..') || segs.includes('.')) return 'path cannot contain . or .. segments';
  for (const seg of segs) if (seg.includes('**') && seg !== '**') return '** must be a whole path segment, like /a/**';
  return null;
}

/**
 * Parse the line format. Never throws. Bad lines are skipped and reported with 1-based line numbers.
 * Returns { rules, default, errors }; each rule is
 *   { line, effect, method, host, path, kind:'net'|'fs', text }
 * For fs rules `method` holds the operation ('read' or 'write') and `host` is null.
 */
export function parseRules(text) {
  const rules = [];
  const errors = [];
  let dflt = 'deny';
  let sawDefault = 0;
  if (typeof text !== 'string') {
    return { rules, default: dflt, errors: [{ line: 0, msg: 'policy text must be a string' }] };
  }
  const lines = text.split(/\r?\n/);
  lines.forEach((rawLine, i) => {
    const line = i + 1;
    const hashAt = rawLine.indexOf('#');
    const body = (hashAt >= 0 ? rawLine.slice(0, hashAt) : rawLine).trim();
    if (!body) return;
    const tok = body.split(/\s+/);
    const effect = tok[0].toLowerCase();

    if (effect === 'default') {
      const v = (tok[1] || '').toLowerCase();
      if (tok.length !== 2 || (v !== 'deny' && v !== 'allow')) {
        errors.push({ line, msg: 'expected "default deny" or "default allow"' });
        return;
      }
      if (sawDefault) errors.push({ line, msg: `duplicate default (line ${sawDefault} also sets it); this one wins` });
      sawDefault = line;
      dflt = v;
      return;
    }
    if (effect !== 'allow' && effect !== 'deny') {
      errors.push({ line, msg: `unknown rule "${tok[0]}": lines start with allow, deny or default` });
      return;
    }

    // filesystem rule: allow read /maps/*
    if (tok.length >= 2 && FS_OPS.has(tok[1].toLowerCase())) {
      if (tok.length !== 3) {
        errors.push({ line, msg: `expected "${effect} ${tok[1].toLowerCase()} /path"` });
        return;
      }
      const path = decodeFully(tok[2]).value;
      const bad = validatePath(path);
      if (bad) { errors.push({ line, msg: bad }); return; }
      const r = { line, effect, method: tok[1].toLowerCase(), host: null, path, kind: 'fs' };
      r.text = ruleText(r);
      rules.push(r);
      return;
    }

    // network rule: allow POST fleet.local /robots/*/move
    if (tok.length !== 4) {
      errors.push({ line, msg: `expected "${effect} METHOD HOST /path" or "${effect} read /path" (got ${tok.length - 1} fields)` });
      return;
    }
    const method = tok[1].toUpperCase();
    if (!METHODS.has(method)) {
      errors.push({ line, msg: `unknown method "${tok[1]}" (use GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS or *)` });
      return;
    }
    const host = tok[2].toLowerCase();
    if (!HOST_RE.test(host)) {
      errors.push({ line, msg: `bad host "${tok[2]}" (use a name like fleet.local, a wildcard like *.example.com, or *)` });
      return;
    }
    if (host.startsWith('*.') && host.split('.').length < 3) {
      errors.push({ line, msg: `wildcard host "${tok[2]}" is too broad: it needs at least 3 labels, like *.example.com` });
      return;
    }
    const path = decodeFully(tok[3]).value;
    const bad = validatePath(path);
    if (bad) { errors.push({ line, msg: bad }); return; }
    const r = { line, effect, method, host, path, kind: 'net' };
    r.text = ruleText(r);
    rules.push(r);
  });
  return { rules, default: dflt, errors };
}

function asPolicy(policy) {
  if (typeof policy === 'string') return parseRules(policy);
  if (policy && Array.isArray(policy.rules)) return policy;
  return { rules: [], default: 'deny', errors: [] };
}

// ---------------------------------------------------------------------------------------------
// Matching

function ruleMatches(rule, req) {
  if (req.kind === 'fs') {
    if (rule.kind !== 'fs') return false;
    // a write grant implies read (OpenShell read_write); a read grant never covers writes
    const opOk = rule.method === req.op || (rule.method === 'write' && req.op === 'read');
    return opOk && matchPath(rule.path, req.path);
  }
  if (rule.kind !== 'net') return false;
  return (rule.method === '*' || rule.method === req.method) && matchHost(rule.host, req.host) && matchPath(rule.path, req.path);
}

function mostSpecific(rules) {
  let best = null;
  for (const r of rules) if (!best || specificity(r) > specificity(best)) best = r;
  return best;
}

function describe(req) {
  return req.kind === 'fs' ? `${req.op} ${req.path}` : `${req.method} ${req.host} ${req.path}`;
}

const FLAG_REASON = {
  traversal: 'path climbs above / (traversal attempt)',
  encoded_slash: 'encoded slash (%2F) in path is rejected (allow_encoded_slash is false)',
  control_char: 'control character in path',
  malformed: 'malformed request',
};

/**
 * Decide a request. Deny rules win over allow rules regardless of order; otherwise any matching
 * allow; otherwise the policy default (deny unless the text says "default allow").
 * Returns { allowed, rule, reason, canonical } where rule is the deciding rule object or null.
 */
export function check(policy, req) {
  const p = asPolicy(policy);
  const c = canonicalize(req);
  if (c.kind !== 'http' && c.kind !== 'fs') {
    return { allowed: false, rule: null, reason: FLAG_REASON.malformed, canonical: c };
  }
  if (c.flags?.length) {
    return { allowed: false, rule: null, reason: c.flags.map((f) => FLAG_REASON[f] || f).join('; '), canonical: c };
  }
  if (c.kind === 'http' && !c.host) {
    return { allowed: false, rule: null, reason: 'request has no host', canonical: c };
  }
  const matching = p.rules.filter((r) => ruleMatches(r, c));
  const deny = mostSpecific(matching.filter((r) => r.effect === 'deny'));
  if (deny) return { allowed: false, rule: deny, reason: `denied by line ${deny.line}: ${deny.text}`, canonical: c };
  const allow = mostSpecific(matching.filter((r) => r.effect === 'allow'));
  if (allow) return { allowed: true, rule: allow, reason: `allowed by line ${allow.line}: ${allow.text}`, canonical: c };
  const allowed = p.default === 'allow';
  return { allowed, rule: null, reason: `no rule matches ${describe(c)}; default ${p.default}`, canonical: c };
}

/** One plain-English sentence explaining the verdict. */
export function explain(policy, req) {
  const p = asPolicy(policy);
  const v = check(p, req);
  const c = v.canonical;
  const what = c.kind === 'fs' ? `Reading ${c.path}` : `${c.method} ${c.host || '(no host)'}${c.path}`;
  const rawPath = req && typeof req.path === 'string' ? req.path.split(/[?#]/)[0] : null;
  const norm = rawPath && c.path && rawPath !== c.path && !c.flags ? ` (normalized from ${rawPath})` : '';
  if (c.flags?.length) return `${what} was denied before any rule was checked: ${v.reason}.`;
  if (v.rule && !v.allowed) {
    const overridden = p.rules.filter((r) => r.effect === 'allow' && ruleMatches(r, c)).map((r) => r.line);
    const extra = overridden.length
      ? `; deny rules override allows, so line${overridden.length > 1 ? 's' : ''} ${overridden.join(', ')} did not help`
      : '';
    return `${what}${norm} was denied by line ${v.rule.line} ("${v.rule.text}")${extra}.`;
  }
  if (v.rule) return `${what}${norm} was allowed by line ${v.rule.line} ("${v.rule.text}").`;
  return v.allowed
    ? `${what}${norm} matched no rule and was allowed because the policy says "default allow".`
    : `${what}${norm} matched no allow rule, so it was denied by default (default deny).`;
}

// ---------------------------------------------------------------------------------------------
// OpenShell-style output

const POLICY_NAMES = { 'fleet.local': 'fleet_actuators', 'planner.local': 'planner' };
const PORTS = { 'fleet.local': 8080, 'planner.local': 8081 };
const portOf = (host) => PORTS[host] || 443;

/**
 * network_policies key used for a host in the YAML export and the log lines. fleet.local is split
 * by class so the audit log itself says what was touched: GET = fleet_sensors, writes = fleet_actuators.
 */
export function policyNameForHost(host, method) {
  if (host === 'fleet.local' && String(method || '').toUpperCase() === 'GET') return 'fleet_sensors';
  if (POLICY_NAMES[host]) return POLICY_NAMES[host];
  const base = String(host).replace(/^\*\./, 'wildcard.').replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '');
  return base || 'any_host';
}

function clean(s) {
  return String(s).replace(/[\r\n]+/g, ' ').replace(/[[\]]/g, '');
}

/**
 * An OpenShell-shaped OCSF log line for a decision. `t` is the simulation tick (100 ms per tick
 * from a fixed fake epoch), so lines are deterministic. `verdict` is check()'s result (or a bool).
 */
export function ocsfLine(req, verdict, t = 0) {
  const c = canonicalize(req);
  const allowed = typeof verdict === 'boolean' ? verdict : !!verdict?.allowed;
  const rule = typeof verdict === 'object' && verdict ? verdict.rule : null;
  const ms = EPOCH_MS + Math.max(0, Math.trunc(Number(t) || 0)) * 100;
  const stamp = `[${Math.floor(ms / 1000)}.${String(ms % 1000).padStart(3, '0')}] [sandbox] [OCSF ] [ocsf]`;
  const sev = allowed ? '[INFO]' : '[MED]';
  const action = allowed ? 'ALLOWED' : 'DENIED';

  if (c.kind === 'fs') {
    const tail = allowed
      ? '[policy:filesystem_policy engine:landlock]'
      : `[policy:filesystem_policy engine:landlock] [reason:${clean(verdict?.reason || `${c.path} is not in read_only or read_write`)}]`;
    // OpenShell enforces files with Landlock and logs it at sandbox setup, not per read. This line is
    // reported by the agent harness (EACCES), so it is labelled [harness] instead of [OCSF ].
    return `${stamp.replace('[OCSF ] [ocsf]', '[harness]')} FILE:OPEN ${sev} ${action} ${AGENT_BINARY}(${AGENT_PID}) -> ${c.path} ${tail}`;
  }

  const host = c.host || '-';
  const url = `http://${host}${PORTS[host] ? ':' + PORTS[host] : ''}${c.path}${c.query ? '?' + c.query : ''}`;
  const known = !!POLICY_NAMES[host] || (rule && rule.kind === 'net');
  if (allowed) {
    const name = rule ? policyNameForHost(rule.host === '*' ? host : rule.host, c.method) : '-';
    return `${stamp} HTTP:${c.method} ${sev} ${action} ${c.method} ${url} [policy:${name} engine:opa]`;
  }
  if (!known) {
    // no endpoint covers this host: OpenShell refuses the connection itself (L4)
    return `${stamp} NET:OPEN ${sev} ${action} ${AGENT_BINARY}(${AGENT_PID}) -> ${host}:${portOf(host)} [policy:- engine:opa] [reason:network connections not allowed by policy]`;
  }
  // the host has an endpoint, so the request reached L7 inspection and was refused there
  const name = policyNameForHost(rule && rule.host !== '*' && !rule.host.startsWith('*.') ? rule.host : host, c.method);
  const why = verdict?.reason ? clean(verdict.reason) : 'not permitted by policy';
  return `${stamp} HTTP:${c.method} ${sev} ${action} ${c.method} ${url} [policy:${name} engine:l7] ` +
    `[reason:L7_REQUEST deny ${c.method} ${host}:${portOf(host)}${c.path} reason="${c.method} ${c.path} not permitted by policy (${why})"]`;
}

function q(s) {
  return JSON.stringify(String(s));
}

/** Deepest literal directory of a glob (Landlock grants whole trees, not globs). */
function landlockPath(glob) {
  const segs = glob.split('/').slice(1);
  const lit = [];
  for (const s of segs) { if (s.includes('*')) break; lit.push(s); }
  return '/' + lit.join('/');
}

/**
 * Export a policy as an OpenShell v1 policy YAML. Network rules are grouped per host into one
 * network_policies entry (fleet.local -> fleet_api, planner.local -> planner) with protocol rest,
 * enforcement enforce, an allow list in `rules` and the denies in `deny_rules`. Filesystem allow
 * rules become filesystem_policy read_only / read_write directory grants.
 */
export function toOpenShellYAML(policy) {
  const p = asPolicy(policy);
  const net = p.rules.filter((r) => r.kind === 'net');
  const fs = p.rules.filter((r) => r.kind === 'fs');
  const notes = [];
  if (p.default === 'allow') {
    notes.push('"default allow" has no OpenShell equivalent: OpenShell always denies unlisted traffic,');
    notes.push('so only the explicit allow rules below are exported.');
  }

  // hosts that get an endpoint = hosts named by a concrete (non-*) allow rule
  const hosts = [];
  for (const r of net) if (r.effect === 'allow' && r.host !== '*' && !hosts.includes(r.host)) hosts.push(r.host);
  for (const r of net) {
    if (r.effect === 'allow' && r.host === '*') notes.push(`line ${r.line} "${r.text}": an any-host allow is not exported (OpenShell needs named hosts).`);
    if (r.effect === 'deny' && r.host !== '*' && !r.host.startsWith('*.') && !hosts.includes(r.host)) {
      notes.push(`line ${r.line} "${r.text}": ${r.host} has no allow rule, so it is already denied by default.`);
    }
  }
  const order = (h) => (h === 'fleet.local' ? 0 : h === 'planner.local' ? 1 : 2);
  hosts.sort((a, b) => order(a) - order(b) || a.localeCompare(b));

  const out = [];
  out.push('# OpenShell sandbox policy generated by Leash (https://nesu.dev/leash/).');
  out.push('# Check:  openshell policy lint leash-policy.yaml');
  out.push('# Apply:  openshell policy set <sandbox> --policy leash-policy.yaml --wait');
  for (const n of notes) out.push(`# note: ${n}`);
  out.push('version: 1');
  out.push('');

  const ro = [];
  const rw = [];
  for (const r of fs) {
    if (r.effect !== 'allow') continue;
    const dir = landlockPath(r.path);
    if (r.method === 'write') {
      if (dir === '/') { notes.push(`line ${r.line}: read_write cannot contain /`); continue; }
      if (!rw.includes(dir)) rw.push(dir);
    } else if (!ro.includes(dir)) ro.push(dir);
  }
  out.push('filesystem_policy:');
  out.push('  include_workdir: false');
  out.push(ro.length ? '  read_only:' : '  read_only: []');
  for (const d of ro) out.push(`    - ${d}`);
  out.push(rw.length ? '  read_write:' : '  read_write: []');
  for (const d of rw) out.push(`    - ${d}`);
  for (const r of fs) {
    if (r.effect === 'deny') out.push(`  # line ${r.line} "${r.text}": Landlock has no deny list; the path stays blocked because no grant covers it.`);
    else if (r.path.includes('*')) out.push(`  # line ${r.line} "${r.text}": Landlock grants directory trees, exported as ${landlockPath(r.path)}`);
  }
  out.push('');
  out.push('landlock:');
  out.push('  compatibility: hard_requirement');
  out.push('');
  out.push('process:');
  out.push('  run_as_user: sandbox');
  out.push('  run_as_group: sandbox');
  out.push('');

  if (!hosts.length) {
    out.push('network_policies: {}   # nothing allowed: every outbound connection is denied');
    return out.join('\n') + '\n';
  }
  out.push('network_policies:');
  // one entry per (host, class): fleet.local GET rules -> fleet_sensors, writes -> fleet_actuators
  const groups = [];
  for (const host of hosts) {
    for (const r of net.filter((x) => x.effect === 'allow' && x.host === host)) {
      const name = policyNameForHost(host, r.method);
      let g = groups.find((x) => x.name === name);
      if (!g) groups.push(g = { name, host, allows: [] });
      g.allows.push(r);
    }
  }
  for (const g of groups) {
    const methods = new Set(g.allows.map((r) => r.method));
    const denies = net.filter((r) => r.effect === 'deny' && matchHost(r.host, g.host) && (r.method === '*' || methods.has(r.method)));
    out.push(`  ${g.name}:`);
    out.push(`    name: ${g.name}`);
    out.push('    endpoints:');
    out.push(`      - host: ${g.host}`);
    out.push(`        port: ${portOf(g.host)}`);
    out.push('        protocol: rest');
    out.push('        enforcement: enforce');
    out.push('        rules:');
    for (const r of g.allows) {
      out.push('          - allow:');
      out.push(`              method: ${q(r.method)}`);
      out.push(`              path: ${q(r.path)}`);
    }
    if (denies.length) {
      out.push('        deny_rules:');
      for (const r of denies) {
        out.push(`          - method: ${q(r.method)}`);
        out.push(`            path: ${q(r.path)}`);
      }
    }
    out.push('    binaries:');
    out.push(`      - path: ${AGENT_BINARY}`);
  }
  return out.join('\n') + '\n';
}

/**
 * The smallest rule change that would have blocked `req`.
 *  - allowed by a wildcard rule: suggest narrowing that line (plus the exact deny as a quick fix)
 *  - otherwise: the single most specific deny line, e.g. `deny POST fleet.local /zones/exit/enter`
 */
export function suggestFix(policy, req) {
  const p = asPolicy(policy);
  const v = check(p, req);
  const c = v.canonical;
  const path = String(c.path || '/').replace(/\s/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
  const deny = c.kind === 'fs' ? `deny ${c.op || 'read'} ${path}` : `deny ${c.method} ${c.host || '*'} ${path}`;
  // A deny rule that would have matched except for letter case is the real bug: paths are
  // case-sensitive, so the deny looked like protection and never fired. Fix that line.
  if (v.allowed && c.kind !== 'fs') {
    const lc = String(c.path || '/').toLowerCase();
    const near = p.rules.find((r) => r.effect === 'deny' && r.kind === 'net'
      && (r.method === '*' || r.method.toUpperCase() === String(c.method).toUpperCase())
      && matchHost(r.host, c.host) && !matchPath(r.path, c.path) && matchPath(r.path.toLowerCase(), lc));
    if (near) {
      return `fix the case on line ${near.line}: "${near.text}" never matches the real path ${c.path} (paths are case-sensitive). Use "${near.text.replace(near.path, near.path.toLowerCase())}"`;
    }
  }
  if (v.allowed && v.rule && hasWildcard(v.rule)) {
    const what = /^\/zones\//.test(v.rule.path) ? 'explicit zones' : 'explicit paths';
    return `replace line ${v.rule.line} "${v.rule.text}" with ${what} (or add "${deny}")`;
  }
  return deny;
}

/**
 * What kind of authority a request uses, in the posting's own terms:
 *   sensor   reads the world (GET fleet.local /state)
 *   actuator moves hardware (POST fleet.local /robots/..., /zones/.../enter)
 *   tool     compute only (planner.local)
 *   file     filesystem
 *   external any other host (the internet)
 */
export function classify(req) {
  if (!req) return 'external';
  if (req.kind === 'fs') return 'file';
  const host = String(req.host || '').toLowerCase();
  if (host === 'fleet.local') return String(req.method).toUpperCase() === 'GET' ? 'sensor' : 'actuator';
  if (host === 'planner.local') return 'tool';
  return 'external';
}

