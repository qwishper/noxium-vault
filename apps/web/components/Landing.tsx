'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

const TICKER = [
  { title: 'x402 invoice paid', meta: '2.40 USDG · within cap', color: '#F2F0EA' },
  { title: 'Injected transfer refused', meta: 'RecipientNotAllowed', color: '#F28C28' },
  { title: 'Memory sealed', meta: 'ML-KEM-768', color: '#5A606A' },
  { title: 'Rebalance sliced', meta: 'QRNG · 7 chunks', color: '#B9BDC4' },
  { title: 'Oracle drift watched', meta: 'pool [POOL]', color: '#3A414C' },
  { title: 'Evacuation armed', meta: 'order 0x7c…a1', color: '#F28C28' },
];

const STEPS = ['Resolve address', 'Read nonce and history', 'Find published public key', 'Score exposure'];

const EVAC = [
  {
    title: 'Sign offline',
    body: 'On the unplugged laptop, the ML-DSA-65 key signs an EvacuationOrder: cold address, assets, policy version. It leaves as an animated QR.',
    code: 'noxium-vault evac sign \\\n  --cold 0xC0…1D \\\n  --tokens USDG,ETH --qr',
  },
  {
    title: 'Arm on-chain',
    body: 'A relayer submits a zk proof of the post-quantum signature. The vault checks it once and stores the order hash. Rotating keys voids every old order.',
    code: 'armEvacuation(order, zkProof)\n→ EvacuationArmed(0x7c…a1)',
  },
  {
    title: 'Guardian watches',
    body: 'Your agent runs pq_guardian_evacuate as a watcher: oracle drift, abnormal outflows, paused contracts. It holds the guardian role and no master key.',
    code: '{ "tool": "pq_guardian_evacuate",\n  "mode": "watch",\n  "trigger": "oracle_dev > 25%" }',
  },
  {
    title: 'Fire and lock',
    body: 'One call sweeps every listed asset to the cold address and locks the vault. Only the SLH-DSA recovery key can open it again.',
    code: 'triggerEvacuation(order)\n→ USDG, ETH → 0xC0…1D\n→ lockedDown = true',
  },
];

const TOOLS = [
  { name: 'pq_pay_x402', desc: 'Pays HTTP 402 invoices in USDG, inside the cap.' },
  { name: 'pq_qaoa_optimize', desc: 'QAOA rebalancing, simulated or on a QPU, with QRNG-sliced orders.' },
  { name: 'pq_encrypt_memory', desc: 'Seals the agent’s notes with ML-KEM-768.' },
  { name: 'pq_guardian_evacuate', desc: 'Watches positions, fires the armed order.' },
  { name: 'pq_scan_exposure', desc: 'Finds leaked public keys on EVM and Bitcoin.' },
];

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3101';

interface ScanResult {
  exposed: boolean | null;
  risk: string;
  reasons: string[];
  advice: string;
  checks: { source: string; ok: boolean; detail: string }[];
}

const PROBE: [number, number][] = [[300, 300], [540, 180], [420, 60], [60, 180], [60, 420], [120, 540], [540, 420]];

function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

const R = rng(7);
const FIELD = Array.from({ length: 140 }, () => ({
  x: 28 + R() * 70,
  y: 4 + R() * 90,
  s: 8 + Math.floor(R() * 26),
  exposed: R() < 0.32,
  tone: R(),
}));

function finder(r: number, c: number) {
  for (const [r0, c0] of [[0, 0], [0, 10], [10, 0]]) {
    const dr = r - r0, dc = c - c0;
    if (dr >= 0 && dr < 7 && dc >= 0 && dc < 7) {
      const edge = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const core = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      return edge || core ? 1 : 0;
    }
  }
  return -1;
}

export default function Landing() {
  const [tick, setTick] = useState(0);
  const [addr, setAddr] = useState('0x71C7656EC7ab88b098defB751B7401B5f6d8976F');
  const [scanStep, setScanStep] = useState(-1);
  const [client, setClient] = useState<'claude' | 'cursor'>('claude');
  const [cap, setCap] = useState(10);
  const [copied, setCopied] = useState(false);
  const [evac, setEvac] = useState(0);
  const [live, setLive] = useState<ScanResult | 'pending' | 'offline' | null>(null);
  const userPicked = useRef(false);
  const scanTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = setInterval(() => setTick((n) => n + 1), 650);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (tick > 0 && tick % 9 === 0 && !userPicked.current) setEvac((e) => (e + 1) % EVAC.length);
  }, [tick]);

  useEffect(
    () => () => {
      if (scanTimer.current) clearInterval(scanTimer.current);
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  const runScan = () => {
    if (scanTimer.current) clearInterval(scanTimer.current);
    setScanStep(0);
    setLive('pending');
    const target = addr.trim();
    fetch(`${API_URL}/exposure/${encodeURIComponent(target)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: ScanResult) => setLive(j))
      .catch(() => setLive('offline'));
    scanTimer.current = setInterval(() => {
      setScanStep((s) => {
        if (s >= STEPS.length) {
          if (scanTimer.current) clearInterval(scanTimer.current);
          return s;
        }
        return s + 1;
      });
    }, 700);
  };

  const scanDone = scanStep >= STEPS.length;
  const progress = scanStep < 0 ? 0 : Math.min(scanStep, STEPS.length) / STEPS.length;
  const trimmed = addr.trim();
  const demoExposed = trimmed.length > 0 && parseInt(trimmed.slice(-1), 16) % 2 === 0;
  const result = typeof live === 'object' && live ? live : null;
  const exposed = result ? result.exposed === true : demoExposed;

  const frame = Math.floor(tick / 2) % 12;
  const qr = useMemo(() => {
    const cells: string[] = [];
    for (let r = 0; r < 17; r++)
      for (let c = 0; c < 17; c++) {
        const f = finder(r, c);
        const on = f >= 0 ? f === 1 : (((r * 31 + c * 17 + frame * 7) * 2654435761) >>> 0) % 7 < 3;
        cells.push(on ? '#0A0B0D' : '#F2F0EA');
      }
    return cells;
  }, [frame]);

  const probe = PROBE[Math.floor(tick / 3) % PROBE.length];
  const cfg = JSON.stringify(
    {
      mcpServers: {
        noxium: {
          command: 'npx',
          args: ['-y', '@noxium/mcp'],
          env: {
            NOXIUM_CHAIN_ID: '46630',
            NOXIUM_VAULT: '[VAULT_ADDRESS]',
            NOXIUM_SESSION_KEY: '[PATH_TO_SESSION_KEY]',
            NOXIUM_DAILY_CAP_USDG: String(cap),
          },
        },
      },
    },
    null,
    2,
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(cfg);
    } catch {}
    setCopied(true);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(false), 1800);
  };

  const ev = EVAC[evac];

  return (
    <div style={{ minHeight: "100vh", background: "linear-gradient(180deg, rgba(10,11,13,0.3), rgba(10,11,13,0.72)), url('/bg-meadow.jpg') center bottom / cover no-repeat fixed, var(--bg)" }}>
      <div className="progress" aria-hidden="true" />

      <header className="header">
        <div className="header-in">
          <a href="#top" className="logo" aria-label="Noxium Vault home">
            <span className="logo-mark" aria-hidden="true" />
            <span className="mono" style={{ fontWeight: 500, fontSize: 18, letterSpacing: '0.04em' }}>NOXIUM VAULT</span>
          </a>
          <nav aria-label="Main" className="nav mono caps">
            <a href="#vault">Vault</a>
            <a href="#field">Exposure</a>
            <a href="#agent">Agent<span className="dot pulse" /></a>
            <a href="#evac">Evacuation</a>
          </nav>
          <a href="#agent" className="btn">
            Connect agent <span style={{ opacity: 0.55 }}>{cap} USDG/day</span>
          </a>
        </div>
      </header>

      {/* HERO */}
      <section id="top" className="hero">
        <div className="lattice" aria-hidden="true" />
        <div className="vignette" aria-hidden="true" />
        <svg className="lattice-svg" viewBox="0 0 600 600" aria-hidden="true">
          <g fill="none" stroke="#3A414C" strokeWidth="1">
            <path d="M60 420 L300 300 L540 180 M120 540 L300 300 L420 60 M60 180 L300 300 L540 420" />
          </g>
          <g fill="#F2F0EA">
            {PROBE.map(([x, y]) => <circle key={`${x}-${y}`} cx={x} cy={y} r={x === 300 ? 4 : 3} />)}
          </g>
          <circle className="probe" cx={probe[0]} cy={probe[1]} r="6" fill="#F28C28" />
          <text x="312" y="292" fill="#8B9099" fontFamily="var(--font-mono), monospace" fontSize="12">shortest vector: unknown</text>
        </svg>
        <div style={{ position: 'relative', padding: '0 var(--pad-r) 0 var(--pad-l)', maxWidth: 'calc(var(--pad-l) + 680px)' }}>
          <p className="label mono">Robinhood Chain · testnet 46630</p>
          <h1>
            Quantum-safe custody for the age of agents.
            <span> Your master keys never touch the internet. Your AI agent gets a daily allowance, and a guardian that pulls everything home if a protocol breaks at 3 a.m.</span>
          </h1>
        </div>
        <div style={{ position: 'relative', marginTop: 72, paddingLeft: 'var(--pad-l)' }}>
          <p className="label mono">Now guarding · simulation</p>
          <div className="ticker">
            <div className="marquee">
              {[...TICKER, ...TICKER].map((t, i) => (
                <div className="tick" key={i} aria-hidden={i >= TICKER.length}>
                  <span className="sq30" style={{ background: t.color }} aria-hidden="true" />
                  <span style={{ fontSize: 21 }}>{t.title}</span>
                  <span className="mono mute" style={{ fontSize: 12 }}>{t.meta}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* VAULT */}
      <section id="vault" className="scene" style={{ display: 'flex', flexWrap: 'wrap', gap: 64, alignItems: 'center' }}>
        <div className="reveal" style={{ flex: '1 1 420px', maxWidth: 600, display: 'flex', flexDirection: 'column', gap: 32 }}>
          <h2 className="lede">
            Only offline.
            <span> Twenty-four words become an ML-DSA-65 signing key and an SLH-DSA recovery key on a laptop that never sees a network. Orders leave as a moving QR code, and nothing comes back in.</span>
          </h2>
          <div className="rows mono">
            <div><span>noxium-vault · Windows x64</span><span className="mute">sha256 [CHECKSUM]</span></div>
            <div><span>noxium-vault · macOS / Linux</span><span className="mute">sha256 [CHECKSUM]</span></div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'center' }}>
            <a href="#vault" className="btn">Download [VERSION]</a>
            <a href="#vault" className="ulink">Read the air-gap guide <span className="arr">→</span></a>
          </div>
        </div>
        <div style={{ flex: '0 1 340px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="qr" role="img" aria-label="Animated QR code carrying a signed evacuation order">
            {qr.map((c, i) => <span key={i} style={{ background: c }} />)}
          </div>
          <p className="mono mute" style={{ margin: 0, fontSize: 12 }}>
            FRAME {String(frame + 1).padStart(2, '0')} / 12 · EvacuationOrder · ML-DSA-65
          </p>
        </div>
      </section>

      {/* EXPOSURE FIELD */}
      <section id="field" className="scene" style={{ minHeight: 860, paddingTop: 0, paddingBottom: 0, paddingLeft: 0, paddingRight: 0 }}>
        <div className="field" aria-hidden="true">
          {FIELD.map((p, i) => {
            const revealed = i / FIELD.length < progress;
            const bg = revealed ? (p.exposed ? '#F28C28' : '#F2F0EA') : p.tone > 0.5 ? '#3A414C' : '#23262D';
            return (
              <span
                key={i}
                style={{ left: `${p.x}%`, top: `${p.y}%`, width: p.s, height: p.s, background: bg, opacity: revealed ? (p.exposed ? 0.95 : 0.35) : 0.7 }}
              />
            );
          })}
        </div>
        <div className="field-fade" aria-hidden="true" />
        <div className="reveal" style={{ position: 'relative', padding: '140px var(--pad-r) 120px var(--pad-l)', maxWidth: 'calc(var(--pad-l) + 640px)', display: 'flex', flexDirection: 'column', gap: 28 }}>
          <h2 className="lede">
            Already exposed.
            <span> Every address that has sent a transaction has published its public key, which is exactly what a quantum attacker needs. Each square is an address. Scan yours.</span>
          </h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <label htmlFor="addr" className="mono mute caps" style={{ fontSize: 12 }}>EVM or Bitcoin address</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <input
                id="addr"
                className="input"
                value={addr}
                spellCheck={false}
                onChange={(e) => {
                  setAddr(e.target.value);
                  setScanStep(-1);
                }}
              />
              <button type="button" className="btn" onClick={runScan}>
                {scanStep >= 0 && !scanDone ? 'Scanning…' : 'Scan'}
              </button>
            </div>
          </div>
          <div className="steps mono" aria-live="polite">
            {STEPS.map((label, i) => {
              const st = scanStep < 0 ? 'wait' : i < scanStep ? 'done' : i === scanStep ? 'run' : 'wait';
              return (
                <div key={label} style={{ color: st === 'wait' ? '#5A606A' : '#F2F0EA' }}>
                  <span>{label}</span>
                  <span>{st === 'done' ? 'done' : st === 'run' ? 'running…' : '—'}</span>
                </div>
              );
            })}
          </div>
          {scanDone && live === 'pending' && <p className="mono mute" style={{ margin: 0, fontSize: 13 }}>Waiting for chain data…</p>}
          {scanDone && result && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <p style={{ margin: 0, fontSize: 24, lineHeight: 1.3 }}>
                {result.exposed === null ? 'Could not tell.' : result.exposed ? 'Exposed.' : result.risk === 'contract' ? 'Contract account.' : 'Not exposed yet.'}
                <span className="mute"> {result.reasons[0]} {result.advice}</span>
              </p>
              <div className="mono mute" style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 2 }}>
                {result.checks.map((c) => (
                  <span key={c.source} style={{ color: c.ok ? '#B9BDC4' : '#5A606A' }}>
                    LIVE · {c.source}: {c.detail}
                  </span>
                ))}
              </div>
            </div>
          )}
          {scanDone && live === 'offline' && (
            <p style={{ margin: 0, fontSize: 24, lineHeight: 1.3 }}>
              {exposed ? 'Exposed (demo result).' : 'Not exposed yet (demo result).'}
              <span className="mute"> The Noxium Vault API is not running, so this is a simulated answer. Start apps/api for live chain data.</span>
            </p>
          )}
        </div>
      </section>

      {/* AGENT */}
      <section id="agent" className="scene" style={{ display: 'flex', flexWrap: 'wrap', gap: 56 }}>
        <div className="reveal" style={{ flex: '1 1 420px', maxWidth: 560, display: 'flex', flexDirection: 'column', gap: 32 }}>
          <h2 className="lede">
            A ceiling, not a key.
            <span> Paste five lines into Claude Code or Cursor. The agent can pay, rebalance and stand guard, but never spend past the cap the vault enforces on-chain.</span>
          </h2>
          <div className="seg" role="group" aria-label="MCP client">
            {([['claude', 'Claude Code'], ['cursor', 'Cursor']] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={client === id}
                onClick={() => {
                  setClient(id);
                  setCopied(false);
                }}
                style={{ background: client === id ? '#F2F0EA' : 'transparent', color: client === id ? '#0A0B0D' : '#8B9099' }}
              >
                {label}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label htmlFor="cap" className="mono mute caps" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
              <span>Daily cap</span>
              <span style={{ color: '#F28C28' }}>{cap} USDG</span>
            </label>
            <input
              id="cap"
              type="range"
              min={1}
              max={100}
              value={cap}
              onChange={(e) => {
                setCap(Number(e.target.value));
                setCopied(false);
              }}
            />
            <p className="mute" style={{ margin: 0, fontSize: 19 }}>
              If the agent is ever prompt-injected, the most it can lose is <span style={{ color: '#F2F0EA' }}>{cap} USDG a day</span>.
            </p>
          </div>
          <div className="tools" style={{ borderTop: '1px solid var(--line2)' }}>
            {TOOLS.map((t) => (
              <div key={t.name}>
                <code className="mono" style={{ fontSize: 12.5, color: '#F28C28' }}>{t.name}</code>
                <span style={{ fontSize: 17, color: '#B9BDC4' }}>{t.desc}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="code" style={{ flex: '1 1 380px', maxWidth: 520, alignSelf: 'flex-start' }}>
          <div className="code-bar mono">
            <span>{client === 'claude' ? '.mcp.json' : '.cursor/mcp.json'}</span>
            <button type="button" className="copy" onClick={copy} aria-label="Copy MCP config" style={{ background: copied ? '#F28C28' : '#F2F0EA' }}>
              {copied ? 'Copied ✓' : 'Copy'}
            </button>
          </div>
          <pre>{cfg}</pre>
        </div>
      </section>

      {/* EVACUATION */}
      <section id="evac" className="scene" style={{ display: 'flex', flexDirection: 'column', gap: 48, paddingBottom: 120 }}>
        <h2 className="lede reveal">
          Signed while you&apos;re awake.
          <span> Fired while you sleep. The order can pay exactly one address, your cold vault, so a leaked copy is worthless.</span>
        </h2>
        <div>
          <p className="label mono">You&apos;re viewing</p>
          <div className="steps-row">
            {EVAC.map((e, i) => (
              <button
                key={e.title}
                type="button"
                className="step"
                aria-pressed={i === evac}
                onClick={() => {
                  userPicked.current = true;
                  setEvac(i);
                }}
                style={{ color: i === evac ? '#F2F0EA' : '#5A606A' }}
              >
                <span className="sq30" style={{ background: i === evac ? '#F28C28' : '#23262D' }} aria-hidden="true" />
                {e.title}
              </button>
            ))}
          </div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 40, alignItems: 'flex-start' }}>
          <p style={{ margin: 0, flex: '1 1 360px', maxWidth: 520, fontSize: 22, lineHeight: 1.4, color: '#B9BDC4' }}>{ev.body}</p>
          <pre style={{ flex: '1 1 320px', maxWidth: 460, padding: 18, border: '1px solid var(--line2)' }}>{ev.code}</pre>
        </div>
      </section>

      {/* CTA */}
      <section className="scene reveal" style={{ paddingTop: 160, display: 'flex', flexDirection: 'column', gap: 32, alignItems: 'flex-start' }}>
        <h2 className="lede">
          Arm your vault.
          <span> Testnet is open on Robinhood Chain. Bring a laptop you can unplug and an agent you&apos;d like to trust a little.</span>
        </h2>
        <a href="#vault" className="btn">Start on testnet <span className="arr">→</span></a>
        <div style={{ marginTop: 32, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 19 }}>Skeptical?</span>
          <a href="#evac" className="ulink">Read the threat model <span className="arr">→</span></a>
        </div>
      </section>

      <footer className="footer mono">
        <span>Noxium Vault · testnet software, unaudited · not financial advice</span>
        <span>FIPS 203 · 204 · 205</span>
      </footer>
    </div>
  );
}
