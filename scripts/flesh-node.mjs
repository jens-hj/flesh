#!/usr/bin/env node
// FLESH Mesh Peer Node — zero-dependency, wire-compatible with native Blood flesh-daemon.
// Implements Ed25519 key-pinned pairing, constant-time HMAC-SHA256 peer auth,
// live harness detection, and bidirectional multiplexed cluster settings sync.

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HOME = os.homedir();
const CONFIG_DIR = path.join(HOME, '.config', 'flesh');
const MESH_DIR = path.join(CONFIG_DIR, 'mesh');
const KEY_PATH = path.join(MESH_DIR, 'ed25519.pem');
const PEERS_PATH = path.join(MESH_DIR, 'peers.json');
const SETTINGS_PATH = path.join(CONFIG_DIR, 'settings.json');
const META_PATH = path.join(MESH_DIR, 'node-meta.json');

fs.mkdirSync(MESH_DIR, { recursive: true, mode: 0o700 });

// Augment PATH so LaunchAgents / non-login shells find Homebrew, ~/.local/bin, nvm, bun, cargo, etc.
const EXTRA_PATHS = [
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin',
  '/usr/local/bin',
  path.join(HOME, '.local', 'bin'),
  path.join(HOME, '.cargo', 'bin'),
  path.join(HOME, '.bun', 'bin'),
  path.join(HOME, '.npm-global', 'bin'),
  path.join(HOME, '.blood', 'bin'),
  '/Applications/Tailscale.app/Contents/MacOS',
];
const currentPathParts = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
for (const p of EXTRA_PATHS) {
  if (!currentPathParts.includes(p)) currentPathParts.push(p);
}
process.env.PATH = currentPathParts.join(path.delimiter);

function parseArgs(argv) {
  const out = {
    port: Number(process.env.FLESH_PORT || 8787),
    bind: process.env.FLESH_BIND || '127.0.0.1',
    endpoint: process.env.FLESH_ENDPOINT || '',
    pair: '',
    once: false,
    leave: false,
    status: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' && i + 1 < argv.length) out.port = Number(argv[++i]);
    else if (a === '--bind' && i + 1 < argv.length) out.bind = argv[++i];
    else if (a === '--endpoint' && i + 1 < argv.length) out.endpoint = argv[++i];
    else if (a === '--pair' && i + 1 < argv.length) out.pair = argv[++i];
    else if (a === '--once') out.once = true;
    else if (a === '--leave') out.leave = true;
    else if (a === '--status') out.status = true;
  }
  return out;
}

function cmdExists(bin) {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const full = path.join(dir, bin);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      return true;
    } catch {}
  }
  return false;
}

function detectAgents() {
  const out = [];
  if (cmdExists('claude')) out.push('claude');
  if (cmdExists('agy') || cmdExists('antigravity')) out.push('antigravity');
  if (cmdExists('opencode')) out.push('opencode');
  if (cmdExists('codex')) out.push('codex');
  out.push('shell');
  return out;
}

function osArch() {
  return `${process.platform}/${process.arch}`;
}

function ensureIdentity(endpoint) {
  let privPem;
  if (fs.existsSync(KEY_PATH)) {
    privPem = fs.readFileSync(KEY_PATH, 'utf8');
  } else {
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    fs.writeFileSync(KEY_PATH, privPem, { mode: 0o600 });
  }
  const pubKey = crypto.createPublicKey(privPem);
  const pubPem = pubKey.export({ type: 'spki', format: 'pem' }).toString();
  const pubkey_b64 = pubPem
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith('-----'))
    .join('');
  const fingerprint = crypto.createHash('sha256').update(pubkey_b64, 'utf8').digest('hex').slice(0, 16);
  const hostname = os.hostname().replace(/\.local$/, '');
  return {
    machine_id: fingerprint,
    hostname,
    endpoint,
    fingerprint,
    pubkey_b64,
  };
}

function ctEq(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function signRequest(secretHex, ts, method, reqPath, body) {
  return crypto
    .createHmac('sha256', Buffer.from(secretHex, 'hex'))
    .update(`${ts}\n${method}\n${reqPath}\n${body}`, 'utf8')
    .digest('hex');
}

function classifyTransport(endpoint) {
  const e = (endpoint || '').trim();
  if (!e || e === 'local') return 'This device';
  if (e.includes('100.') || e.includes('.ts.net') || e.includes('wg0')) return 'Tailscale / WG';
  if (e.includes('127.0.0.1') || e.includes('localhost')) return 'SSH Tunnel';
  if (e.startsWith('https://')) return 'HTTPS Mesh';
  if (e.includes('192.168.') || e.includes('10.') || e.includes('172.')) return 'Direct LAN';
  return 'Direct Peer';
}

function validEndpoint(value) {
  if (typeof value !== 'string' || /[\s\x00-\x1f\x7f]/.test(value)) return false;
  const match = /^https?:\/\/([a-z0-9.-]{1,253})(?::([1-9]\d{0,4}))?$/i.exec(value);
  if (!match || Number(match[2]) > 65535) return false;
  if (!match[1].split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return false;
  try { return new URL(value).hostname === match[1].toLowerCase(); } catch { return false; }
}

function validPeer(sp) {
  const p = sp?.peer;
  return !!p && validEndpoint(p.endpoint) && typeof p.pubkey_b64 === 'string' &&
    p.pubkey_b64.length > 0 && p.pubkey_b64.length <= 256 && p.machine_id !== identity.machine_id &&
    p.machine_id === p.fingerprint && p.fingerprint === crypto.createHash('sha256').update(p.pubkey_b64).digest('hex').slice(0, 16) &&
    typeof sp.shared_secret === 'string' && /^[a-f0-9]{64}$/i.test(sp.shared_secret);
}

function parsePairUri(raw) {
  const t = (raw || '').trim();
  if (!t.startsWith('flesh-pair://v1/')) return null;
  const parts = t.slice(16).split('/');
  if (parts.length !== 3) return null;
  const [hp, fingerprint, token] = parts;
  if (!hp || !/^[a-f0-9]{16}$/i.test(fingerprint) || !/^[a-f0-9]{64}$/i.test(token)) return null;
  const endpoint = hp.startsWith('https+') ? `https://${hp.slice(6)}` : `http://${hp}`;
  return validEndpoint(endpoint) ? { endpoint, fingerprint, token } : null;
}

function loadMesh() {
  try {
    const raw = fs.readFileSync(PEERS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    const mesh = {
      ...parsed,
      peers: Array.isArray(parsed.peers) ? parsed.peers.filter(validPeer) : [],
      links: Array.isArray(parsed.links) ? parsed.links : [],
      local_enabled: parsed.local_enabled !== false,
    };
    if (!mesh.directional) {
      for (const { peer } of mesh.peers) {
        for (const [from_id, to_id] of [[peer.machine_id, identity.machine_id], [identity.machine_id, peer.machine_id]]) {
          if (!mesh.links.some(l => l.from_id === from_id && l.to_id === to_id)) {
            mesh.links.push({ from_id, to_id, transport: peer.transport, access: 'Read-only', active: true });
          }
        }
      }
      mesh.directional = true;
    }
    return mesh;
  } catch {
    return { peers: [], links: [], local_enabled: true, directional: true };
  }
}

function saveMesh(m) {
  fs.mkdirSync(MESH_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(PEERS_PATH, JSON.stringify(m, null, 2), { mode: 0o600 });
}

function loadMeta() {
  try {
    return JSON.parse(fs.readFileSync(META_PATH, 'utf8'));
  } catch {
    return { settings_override: false, rev: 0 };
  }
}

function saveMeta(meta) {
  fs.writeFileSync(META_PATH, JSON.stringify(meta, null, 2), { mode: 0o600 });
}

function defaultSettings() {
  return {
    claude_model: 'claude-opus-5-6',
    agy_model: 'gemini-4-neon',
    opencode_model: 'anthropic/claude-opus-5-6',
    codex_model: 'gpt-6.3-astra',
    claude_models: [],
    agy_models: [],
    codex_models: [],
    opencode_models: [],
    effort_level: 'high',
    permission_mode: 'plan',
    pipe_slash_commands: true,
    inject_a2ui_prompt: true,
    body_font: 'ibm-plex-sans',
    mono_font: 'jetbrains-mono',
    projects_base_dir: '',
    usage_show_remaining: true,
    allow_agent_usage_access: true,
  };
}

function loadSettings() {
  try {
    return { ...defaultSettings(), ...JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')) };
  } catch {
    return defaultSettings();
  }
}

function saveSettings(s) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(SETTINGS_PATH, JSON.stringify(s, null, 2), { mode: 0o600 });
}

function detectEndpoint(port) {
  // 1. Try Tailscale DNS + HTTPS serve
  for (const tsBin of ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']) {
    try {
      const raw = execFileSync(tsBin, ['status', '--json'], { timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
      const st = JSON.parse(raw);
      const dns = (st?.Self?.DNSName || '').replace(/\.$/, '');
      if (dns) {
        try {
          execFileSync(tsBin, ['serve', '--bg', `--https=${port}`, `http://127.0.0.1:${port}`], {
            timeout: 3000,
            stdio: 'ignore',
          });
          return { endpoint: `https://${dns}:${port}`, bind: '127.0.0.1' };
        } catch {
          const ips = st?.Self?.TailscaleIPs || [];
          const ip4 = ips.find((x) => x.includes('.'));
          if (ip4) return { endpoint: `http://${ip4}:${port}`, bind: '0.0.0.0' };
        }
      }
    } catch {}
  }
  // 2. Fallback to LAN IPv4
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const addr of list || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        return { endpoint: `http://${addr.address}:${port}`, bind: '0.0.0.0' };
      }
    }
  }
  return { endpoint: `http://127.0.0.1:${port}`, bind: '127.0.0.1' };
}

function upsertPeer(mesh, sp) {
  const idx = mesh.peers.findIndex((p) => p.peer.machine_id === sp.peer.machine_id);
  if (idx >= 0) mesh.peers[idx] = sp;
  else mesh.peers.push(sp);
}

function addLink(mesh, from_id, to_id, transport) {
  if (!from_id || !to_id || from_id === to_id) return;
  const ex = mesh.links.find((l) => l.from_id === from_id && l.to_id === to_id);
  if (ex) {
    ex.active = true;
    ex.transport = transport;
  } else {
    mesh.links.push({ from_id, to_id, transport, access: 'Full access', active: true });
  }
}

async function doPair(identity, rawUri) {
  const parsed = parsePairUri(rawUri);
  if (!parsed) {
    throw new Error('Invalid pairing URI — expected flesh-pair://v1/<host:port>/<fingerprint>/<token>');
  }
  const agents = detectAgents();
  const payload = {
    token: parsed.token,
    machine_id: identity.machine_id,
    hostname: identity.hostname,
    endpoint: identity.endpoint,
    fingerprint: identity.fingerprint,
    pubkey_b64: identity.pubkey_b64,
    os_arch: osArch(),
    available_agents: agents,
  };
  const resp = await fetch(`${parsed.endpoint}/api/mesh/pair`, {
    method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  });
  const data = await resp.json();
  if (!data.ok) {
    throw new Error(data.error || `Pairing rejected (HTTP ${resp.status})`);
  }
  const computedFp = crypto.createHash('sha256').update(data.host_pubkey_b64 || '', 'utf8').digest('hex').slice(0, 16);
  if (!ctEq(computedFp, parsed.fingerprint)) {
    throw new Error('Pinned Ed25519 fingerprint mismatch — aborting link');
  }
  const ep = data.host_endpoint || parsed.endpoint;
  if (!validEndpoint(ep) || !data.host_pubkey_b64 || data.host_pubkey_b64.length > 256 ||
      data.host_id !== computedFp || data.host_fingerprint !== computedFp || data.host_id === identity.machine_id ||
      typeof data.shared_secret !== 'string' || !/^[a-f0-9]{64}$/i.test(data.shared_secret)) {
    throw new Error('Invalid mesh host identity, secret or endpoint');
  }
  const transport = classifyTransport(ep);
  const mesh = loadMesh();
  if (mesh.peers.some(sp => sp.peer.machine_id === data.host_id)) throw new Error('Host already paired');
  upsertPeer(mesh, {
    peer: {
      machine_id: data.host_id,
      hostname: data.host_hostname || data.host_id,
      endpoint: ep,
      fingerprint: computedFp,
      pubkey_b64: data.host_pubkey_b64,
      transport,
      status: 'standby',
      is_local: false,
      links_out: 1,
      latency_ms: 4,
      active_projects: 1,
      os_arch: data.host_os_arch || '',
      available_agents: Array.isArray(data.host_available_agents) ? data.host_available_agents : [],
      settings_override: false,
    },
    shared_secret: data.shared_secret,
  });
  addLink(mesh, identity.machine_id, data.host_id, transport);
  addLink(mesh, data.host_id, identity.machine_id, transport);
  saveMesh(mesh);

  // Immediately adopt cluster settings from host handshake (preserving local projects_base_dir)
  if (data.cluster_settings_json) {
    try {
      const incoming = JSON.parse(data.cluster_settings_json);
      const cur = loadSettings();
      const merged = { ...defaultSettings(), ...incoming, projects_base_dir: cur.projects_base_dir || '' };
      saveSettings(merged);
      saveMeta({ settings_override: false, rev: Math.floor(Date.now() / 1000) });
    } catch {}
  }

  return { host_hostname: data.host_hostname, host_endpoint: ep, host_fingerprint: computedFp, agents };
}

async function doLeave(identity) {
  const mesh = loadMesh();
  const ts = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ machine_id: identity.machine_id });
  for (const sp of mesh.peers) {
    try {
      const sig = signRequest(sp.shared_secret, ts, 'POST', '/api/mesh/revoke-notify', body);
      await fetch(`${sp.peer.endpoint}/api/mesh/revoke-notify`, {
        method: 'POST', redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          'X-Flesh-Peer': identity.machine_id,
          'X-Flesh-Ts': String(ts),
          'X-Flesh-Sig': sig,
        },
        body,
        signal: AbortSignal.timeout(4000),
      });
    } catch {}
  }
  try {
    fs.rmSync(PEERS_PATH, { force: true });
  } catch {}
  console.log(`Unlinked ${identity.hostname} (fp:${identity.fingerprint}) from ${mesh.peers.length} peer(s).`);
}

function verifyHmac(req, reqPath, rawBody) {
  const peerId = req.headers['x-flesh-peer'] || '';
  const tsStr = req.headers['x-flesh-ts'] || '0';
  const sig = req.headers['x-flesh-sig'] || '';
  const ts = Number(tsStr);
  const now = Math.floor(Date.now() / 1000);
  if (!peerId || !/^[a-f0-9]{64}$/i.test(sig) || !Number.isSafeInteger(ts) || Math.abs(now - ts) > 30) return null;
  const mesh = loadMesh();
  const sp = mesh.peers.find((p) => p.peer.machine_id === peerId);
  if (!sp) return null;
  if (reqPath !== '/api/mesh/revoke-notify') {
    const link = mesh.links.find(l => l.from_id === peerId && l.to_id === identity.machine_id && l.active === true);
    if (!mesh.local_enabled || !link || !['Read-only', 'Supervised', 'Auto-accept edits', 'Auto', 'Full access'].includes(link.access)) return null;
    if (reqPath.startsWith('/api/mesh/settings/') && link.access !== 'Full access') return null;
  }
  const expected = signRequest(sp.shared_secret, ts, req.method, reqPath, rawBody);
  return ctEq(expected, sig) ? sp : null;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const args = parseArgs(process.argv.slice(2));
const autoNet = args.endpoint ? { endpoint: args.endpoint, bind: args.bind } : detectEndpoint(args.port);
if (!validEndpoint(autoNet.endpoint)) throw new Error('Invalid local endpoint');
const identity = ensureIdentity(autoNet.endpoint);

if (args.status) {
  const mesh = loadMesh();
  console.log(JSON.stringify({ identity, os_arch: osArch(), available_agents: detectAgents(), peers: mesh.peers.length }, null, 2));
  process.exit(0);
}

if (args.leave) {
  await doLeave(identity);
  process.exit(0);
}

if (args.pair) {
  try {
    const res = await doPair(identity, args.pair);
    console.log(`Paired ${identity.hostname} (${osArch()}, fp:${identity.fingerprint})`);
    console.log(`  Linked host: ${res.host_hostname} (fp:${res.host_fingerprint}) @ ${res.host_endpoint}`);
    console.log(`  Harnesses:   ${res.agents.join(', ')}`);
    console.log(`  Endpoint:    ${identity.endpoint}`);
    if (args.once) process.exit(0);
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }
}

const server = http.createServer(async (req, res) => {
  const host = req.headers.host;
  const origin = ['http://127.0.0.1:' + args.port, 'http://localhost:' + args.port, identity.endpoint]
    .find(ep => new URL(ep).host === host);
  if (!origin || (req.headers.origin !== undefined && req.headers.origin !== origin)) {
    return sendJson(res, 403, { code: 'forbidden' });
  }
  const p = req.url;
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method === 'GET' && p === '/api/health') {
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === 'POST' && p === '/api/mesh/ping') {
    const raw = await readBody(req);
    if (!verifyHmac(req, p, raw)) {
      sendJson(res, 401, { code: 'unauthorized', message: 'invalid peer HMAC signature or expired timestamp' });
      return;
    }
    const meta = loadMeta();
    sendJson(res, 200, {
      ok: true,
      machine_id: identity.machine_id,
      hostname: identity.hostname,
      fingerprint: identity.fingerprint,
      ts: Math.floor(Date.now() / 1000),
      os_arch: osArch(),
      available_agents: detectAgents(),
      settings_override: !!meta.settings_override,
    });
    return;
  }
  if (req.method === 'POST' && p === '/api/mesh/settings/get') {
    const raw = await readBody(req);
    if (!verifyHmac(req, p, raw)) {
      sendJson(res, 401, { code: 'unauthorized', message: 'invalid peer HMAC signature' });
      return;
    }
    const meta = loadMeta();
    const cur = loadSettings();
    sendJson(res, 200, {
      ok: true,
      error: '',
      machine_id: identity.machine_id,
      hostname: identity.hostname,
      os_arch: osArch(),
      available_agents: detectAgents(),
      settings_json: JSON.stringify(cur),
      settings_override: !!meta.settings_override,
      rev: Number(meta.rev || 0),
    });
    return;
  }
  if (req.method === 'POST' && p === '/api/mesh/settings/sync') {
    const raw = await readBody(req);
    if (!verifyHmac(req, p, raw)) {
      sendJson(res, 401, { code: 'unauthorized', message: 'invalid peer HMAC signature' });
      return;
    }
    try {
      const body = JSON.parse(raw);
      const incoming = JSON.parse(body.settings_json || '{}');
      const cur = loadSettings();
      const meta = loadMeta();
      const isCluster = (body.scope || 'cluster') === 'cluster';
      let next;
      if (isCluster) {
        // Cluster-wide default sync: preserve this machine's local projects_base_dir
        next = { ...defaultSettings(), ...incoming, projects_base_dir: cur.projects_base_dir || '' };
        if (body.reset_to_cluster) meta.settings_override = false;
      } else {
        // Explicit per-machine remote configuration
        next = { ...defaultSettings(), ...incoming };
        meta.settings_override = !body.reset_to_cluster;
      }
      meta.rev = Number(body.rev || Math.floor(Date.now() / 1000));
      saveSettings(next);
      saveMeta(meta);
      sendJson(res, 200, {
        ok: true,
        error: '',
        machine_id: identity.machine_id,
        hostname: identity.hostname,
        os_arch: osArch(),
        available_agents: detectAgents(),
        settings_json: JSON.stringify(next),
        settings_override: !!meta.settings_override,
        rev: meta.rev,
      });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }
  if (req.method === 'POST' && p === '/api/mesh/revoke-notify') {
    const raw = await readBody(req);
    const sp = verifyHmac(req, p, raw);
    if (!sp) {
      sendJson(res, 401, { code: 'unauthorized', message: 'invalid peer HMAC signature' });
      return;
    }
    const mesh = loadMesh();
    const id = sp.peer.machine_id;
    mesh.peers = mesh.peers.filter((x) => x.peer.machine_id !== id);
    mesh.links = mesh.links.filter((l) => l.from_id !== id && l.to_id !== id);
    saveMesh(mesh);
    sendJson(res, 200, { ok: true, revoked: id });
    return;
  }
  if (req.method === 'GET' && p === '/') {
    const mesh = loadMesh();
    const hostUrl = mesh.peers[0]?.peer?.endpoint || '';
    if (hostUrl) {
      res.writeHead(302, { Location: hostUrl });
      res.end();
      return;
    }
    sendJson(res, 200, { ok: true });
    return;
  }
  sendJson(res, 404, { code: 'not_found', message: 'route not found' });
});

server.listen(args.port, autoNet.bind, () => {
  console.log(
    `flesh-node listening on http://${autoNet.bind}:${args.port} (mesh: ${identity.hostname} · ${osArch()} · fp:${identity.fingerprint} · ${identity.endpoint} · harnesses: ${detectAgents().join(',')})`
  );
});
