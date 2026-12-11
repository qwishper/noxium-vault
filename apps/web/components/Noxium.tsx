'use client';

import '@/app/noxium.css';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Scene, type SceneId } from './scenes';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3101';

/* ------------------------------------------------------------------ icons */
const Arrow = ({ size = 18 }: { size?: number }) => (
  <svg className="ag-arr" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);
const Up = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 19V5M6 11l6-6 6 6" />
  </svg>
);
const Plus = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    <path d="M12 5v14M5 12h14" />
  </svg>
);
const Link = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
    <path d="M10 14a4 4 0 0 0 5.6 0l3-3a4 4 0 0 0-5.6-5.6l-1 1M14 10a4 4 0 0 0-5.6 0l-3 3a4 4 0 0 0 5.6 5.6l1-1" />
  </svg>
);
const Check = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

/** 7x7 pixel glyphs drawn for Noxium Vault (1 = filled). */
const PIX: Record<string, string[]> = {
  logo: ['0011100', '0111110', '1101011', '1110111', '1101011', '0111110', '0001000'],
  offline: ['1111100', '1000100', '1000100', '1111100', '0010000', '0111001', '0000001'],
  cap: ['0000001', '0000011', '0000111', '0001111', '0011111', '0111111', '1111111'],
  guard: ['0100010', '1110111', '0100010', '0011100', '0111110', '0111110', '0011100'],
  lattice: ['1010101', '0101010', '1010101', '0101010', '1010101', '0101010', '1010101'],
  decoy: ['0111110', '1000001', '1011101', '1010101', '1011101', '1000001', '0111110'],
  plug: ['0100100', '0100100', '1111110', '1111110', '0111100', '0011000', '0011000'],
};
function Pixel({ name, size = 30, color = 'currentColor' }: { name: keyof typeof PIX; size?: number; color?: string }) {
  const rows = PIX[name];
  const c = size / 7;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      {rows.flatMap((r, y) => [...r].map((v, x) => (v === '1' ? <rect key={`${x}-${y}`} x={x * c} y={y * c} width={c - 0.6} height={c - 0.6} fill={color} /> : null)))}
    </svg>
  );
}

/* ------------------------------------------------------------------ content */
const PLACEHOLDERS = [
  'Paste an address to check quantum exposure',
  'Pay for the RWA signal feed, max 3 USDG',
  'Evacuate if the oracle drifts more than 25%',
  'Seal my strategy notes',
  'Pick 3 of TSLA, AMZN, TBILL, GOLD, PLTR',
];

const DEMOS = {
  Agent: {
    title: 'RWA signal feed',
    ask: 'Buy today’s tokenized-equity signals from the research API. Don’t spend more than 3 USDG.',
    reply: 'On it. The API answered 402 Payment Required.',
    steps: ['Quoted 2.40 USDG on Robinhood Chain', 'Checked on-chain allowance: 10.00 left', 'Paid with agentPay from the vault', 'Feed unlocked'],
    panel: 'Vault',
  },
  Vault: {
    title: 'Add a guardian',
    ask: 'Let my Claude agent act as guardian for this vault.',
    reply: 'That needs your offline key. Here is what to sign.',
    steps: ['Built SET_GUARDIAN for nonce 4', 'Showed it as 12 QR frames', 'Air-gapped laptop signed with ML-DSA-65', 'Relayer proved it, vault accepted'],
    panel: 'Air-gapped signer',
  },
  Guardian: {
    title: 'Night watch',
    ask: 'Keep an eye on the lending pool overnight. Pull everything home if it breaks.',
    reply: 'Watching oracle drift, TVL and pause flags.',
    steps: ['03:12 oracle drifted 41% (limit 25%)', 'Assessment: critical', 'Fired the armed evacuation order', 'All USDG and ETH now in your cold wallet'],
    panel: 'Remote vault',
  },
  Scanner: {
    title: 'Exposure check',
    ask: 'Is my old trading wallet safe from a quantum attacker?',
    reply: 'Checking every chain I can reach.',
    steps: ['Robinhood Chain: nonce 0', 'Ethereum: nonce 82, public key published', 'Verdict: exposed', 'Suggested a vault migration order'],
    panel: 'Chains',
  },
} as const;
type DemoKey = keyof typeof DEMOS;

const STANDARDS = ['FIPS 204 · ML-DSA', 'FIPS 205 · SLH-DSA', 'FIPS 203 · ML-KEM', 'Model Context Protocol', 'x402', 'Robinhood Chain', 'SP1 zkVM', 'Foundry'];

const USE_CASES: Record<string, { title: string; body: string; scene: SceneId }[]> = {
  Holders: [
    { title: 'Find out if you are already exposed', body: 'Paste any wallet. If it has ever sent a transaction, its public key is on-chain, waiting for a big enough quantum computer.', scene: 'exposure' },
    { title: 'Move savings behind post-quantum keys', body: 'Twenty-four words on paper become ML-DSA and SLH-DSA keys on a laptop that never goes online.', scene: 'seed' },
    { title: 'A panic button that works while you sleep', body: 'Sign one evacuation order today. If a protocol you use gets drained at 3 a.m., a guardian sends everything to your cold wallet.', scene: 'panic' },
    { title: 'A decoy for bad days', body: 'A different 25th word opens a believable decoy vault and quietly arms a lockdown on the real one.', scene: 'decoy' },
  ],
  Developers: [
    { title: 'Sign admin actions offline', body: 'The CLI turns any vault action into a digest, signs it with ML-DSA-65 and streams it out as animated QR frames.', scene: 'sign' },
    { title: 'Verify post-quantum signatures on-chain', body: 'A zkVM proves the ML-DSA check; the vault only verifies a compact proof through one interface.', scene: 'verify' },
    { title: 'Charge agents with x402', body: 'Answer 402 with a USDG price. The agent pays from its vault and you verify the AgentPaid event on-chain.', scene: 'x402' },
  ],
  'Agent builders': [
    { title: 'Give your agent a budget, not a key', body: 'Five lines of MCP config. The cap lives in the contract, so a prompt-injected agent loses one day of allowance at most.', scene: 'budget' },
    { title: 'Memory nobody else can read', body: 'Notes are sealed with ML-KEM-768. Seal to the vault key and even the agent cannot read them back.', scene: 'memory' },
    { title: 'Plan rebalances with QAOA', body: 'A simulated QAOA circuit picks the basket, compared against the classical optimum. Orders are sliced with quantum randomness.', scene: 'qaoa' },
  ],
};

const FEATURES: { icon: keyof typeof PIX; title: string; body: string }[] = [
  { icon: 'offline', title: 'Keys never online', body: 'Master keys live on an unplugged laptop. Orders leave as QR codes, nothing comes back in.' },
  { icon: 'cap', title: 'Caps enforced on-chain', body: 'Your agent spends inside a daily USDG ceiling and an allowlist the contract checks, not a promise in a prompt.' },
  { icon: 'guard', title: 'A guardian at 3 a.m.', body: 'Fixed rules decide when to evacuate. The order can only pay your cold address, so a leaked copy is worthless.' },
  { icon: 'lattice', title: 'Post-quantum by default', body: 'ML-DSA-65 for daily actions, SLH-DSA for recovery, ML-KEM-768 for memory. All three NIST standards.' },
  { icon: 'decoy', title: 'A decoy under duress', body: 'A second passphrase opens a separate vault and sends a pre-signed lockdown for the real one.' },
  { icon: 'plug', title: 'Plugs into your agent', body: 'Claude Code, Cursor or any MCP client. Five tools: pay, plan, seal, guard and scan.' },
];

const PATHS = [
  { name: 'Scan', body: 'Check any EVM or Bitcoin address for a published public key', status: 'Live', sub: 'no wallet needed', cta: 'Open scanner', href: '#top', note: 'Robinhood Chain + Ethereum' },
  { name: 'Vault CLI', body: 'Generate keys and sign orders on an offline machine', status: 'Testnet', sub: 'chain 46630', cta: 'Get the CLI', href: '/connect', note: 'ML-DSA-65 · SLH-DSA-128s' },
  { name: 'MCP tools', body: 'Give Claude or Cursor a capped allowance and a guardian role', status: 'Testnet', sub: 'chain 46630', cta: 'Copy config', href: '#start', note: '5 tools over stdio' },
  { name: 'Mainnet', body: 'Real funds, after the zk prover ships and an audit is done', status: 'Planned', sub: '', cta: 'Follow progress', href: '#start', note: 'chain 4663' },
];

const isAddress = (s: string) => /^0x[0-9a-fA-F]{40}$/.test(s) || /^(bc1|[13])[a-zA-HJ-NP-Z0-9]{25,62}$/.test(s);

function previewTool(text: string) {
  const t = text.toLowerCase();
  const usd = Number((t.match(/(\d+(?:\.\d+)?)\s*usdg/) ?? [])[1] ?? 5);
  if (/(pay|buy|402|invoice|feed)/.test(t)) return { tool: 'pq_pay_x402', args: { url: 'https://…/feeds/rwa', maxAmountUsdg: usd } };
  if (/(evacuat|exploit|drain|oracle|panic)/.test(t))
    return { tool: 'pq_guardian_evacuate', args: { action: 'evacuate', observations: { oracleDeviationPct: Number((t.match(/(\d+)\s*%/) ?? [])[1] ?? 25) } } };
  if (/(seal|note|memory|encrypt|remember)/.test(t)) return { tool: 'pq_encrypt_memory', args: { action: 'write', name: 'strategy', mode: 'agent' } };
  if (/(pick|rebalanc|portfolio|qaoa|basket)/.test(t)) {
    const syms = (text.match(/\b[A-Z]{3,5}\b/g) ?? ['TSLA', 'AMZN', 'TBILL']).slice(0, 8);
    return { tool: 'pq_qaoa_optimize', args: { assets: syms.map((s) => ({ symbol: s, expectedReturn: '…', volatility: '…' })), budget: Math.max(1, Math.min(syms.length - 1, 3)) } };
  }
  return { tool: 'pq_scan_exposure', args: { address: '0x…' } };
}

interface Scan {
  exposed: boolean | null;
  risk: string;
  reasons: string[];
  advice: string;
  checks: { source: string; ok: boolean; detail: string }[];
}

/* ------------------------------------------------------------------ prompt box */
function Prompt({ value, onChange, onSubmit, placeholder, cap, onCap, airgap, onAirgap, compact, id }: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  placeholder: string;
  cap: number;
  onCap: () => void;
  airgap: boolean;
  onAirgap: () => void;
  compact?: boolean;
  id: string;
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  return (
    <form onSubmit={submit} className="ag-prompt" style={compact ? { marginTop: 0, width: '100%' } : undefined}>
      <div className="ag-input">
        <label htmlFor={id} className="sr-only" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
          Ask Noxium Vault
        </label>
        <input id={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} autoComplete="off" spellCheck={false} />
        <button type="submit" className={`ag-send ${value.trim() ? 'ready' : ''}`} aria-label="Send">
          <Up />
        </button>
      </div>
      {!compact && (
        <div className="ag-tools">
          <button type="button" className="ag-iconbtn" aria-label="Attach a signed order" onClick={() => onChange('Arm my signed evacuation order')}>
            <Plus />
          </button>
          <button type="button" className="ag-iconbtn" aria-label="Use a sample address" onClick={() => onChange('0x71C7656EC7ab88b098defB751B7401B5f6d8976F')}>
            <Link />
          </button>
          <button type="button" className="ag-textbtn" onClick={onCap} aria-label="Change daily cap">
            Daily cap {cap} USDG
          </button>
          <span className="grow" />
          <span>ML-DSA-65</span>
          <button type="button" className={`ag-toggle ${airgap ? 'on' : ''}`} aria-pressed={airgap} aria-label="Air-gapped signing" onClick={onAirgap} />
        </div>
      )}
    </form>
  );
}

/* ------------------------------------------------------------------ page */
export default function Noxium() {
  const [text, setText] = useState('');
  const [ph, setPh] = useState(0);
  const [cap, setCap] = useState(10);
  const [airgap, setAirgap] = useState(true);
  const [answer, setAnswer] = useState<{ kind: 'scan'; data: Scan } | { kind: 'scan-pending' } | { kind: 'scan-offline' } | { kind: 'tool'; data: ReturnType<typeof previewTool> } | null>(null);
  const [demo, setDemo] = useState<DemoKey>('Agent');
  const [step, setStep] = useState(0);
  const [revoked, setRevoked] = useState(false);
  const [uc, setUc] = useState<keyof typeof USE_CASES>('Holders');
  const [progress, setProgress] = useState(0);
  const [showFloat, setShowFloat] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [navSmall, setNavSmall] = useState(false);
  const [copied, setCopied] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) return;
    const t = setInterval(() => setPh((p) => (p + 1) % PLACEHOLDERS.length), 3200);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    setStep(0);
    setRevoked(false);
    const t = setInterval(() => setStep((s) => (s >= 4 ? 4 : s + 1)), 900);
    return () => clearInterval(t);
  }, [demo]);

  useEffect(() => {
    const onScroll = () => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      setProgress(max > 0 ? window.scrollY / max : 0);
      setNavSmall(window.scrollY > 40);
      const h = heroRef.current;
      const cl = document.getElementById('close');
      setShowFloat(!!h && h.getBoundingClientRect().bottom < 120 && !(cl && cl.getBoundingClientRect().top < window.innerHeight * 0.6));
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const submit = () => {
    const v = text.trim() || PLACEHOLDERS[ph];
    if (isAddress(v)) {
      setAnswer({ kind: 'scan-pending' });
      fetch(`${API_URL}/exposure/${encodeURIComponent(v)}`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((data: Scan) => setAnswer({ kind: 'scan', data }))
        .catch(() => setAnswer({ kind: 'scan-offline' }));
    } else {
      setAnswer({ kind: 'tool', data: previewTool(v) });
    }
    heroRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const config = JSON.stringify(
    { mcpServers: { noxium: { command: 'npx', args: ['-y', '@noxium/mcp'], env: { NOXIUM_CHAIN_ID: '46630', NOXIUM_VAULT: '[VAULT_ADDRESS]', NOXIUM_SESSION_KEY: '[PATH_TO_SESSION_KEY]', NOXIUM_DAILY_CAP_USDG: String(cap) } } } },
    null,
    2,
  );
  const copyConfig = async () => {
    try {
      await navigator.clipboard.writeText(config);
    } catch {}
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const promptProps = {
    value: text,
    onChange: setText,
    onSubmit: submit,
    placeholder: PLACEHOLDERS[ph],
    cap,
    onCap: () => setCap((c) => [5, 10, 25, 50][([5, 10, 25, 50].indexOf(c) + 1) % 4]),
    airgap,
    onAirgap: () => setAirgap((a) => !a),
  };

  const d = DEMOS[demo];
  const dots = 28;

  return (
    <div className="ag">
      <div className="ag-bg" aria-hidden="true" />

      {/* nav */}
      <header className={`ag-nav ${navSmall ? 'is-small' : ''}`}>
        <nav className="ag-bar" aria-label="Main">
          <a href="#top" className="ag-logo" aria-label="Noxium Vault home">
            <span className="ag-logo-mark" aria-hidden="true" />
            <span className="ag-word">NOXIUM VAULT</span>
          </a>
          <div className="ag-links">
            <a href="#demo">Tools</a>
            <a href="#features">Security</a>
            <a href="#usecases">Use cases</a>
            <a href="#start">Docs</a>
          </div>
          <a className="ag-nav-cta" href="/connect">
            Connect agent
          </a>
        </nav>
      </header>

      <div className="ag-rail" aria-hidden="true">
        {Array.from({ length: dots }, (_, i) => (
          <span key={i} className={i / dots <= progress ? 'on' : ''} />
        ))}
      </div>

      <main className="ag-main">
        {/* hero */}
        <section id="top" ref={heroRef} className="ag-hero">
          <h1 className="ag-headline">
            Keys stay offline.
            <br />
            Agents stay on a leash.
          </h1>
          <p className="ag-sub">A post-quantum vault on Robinhood Chain for the agents you already use.</p>
          <div className="ag-ctas">
            <a className="ag-btn ag-btn-solid" href="/connect">
              Connect agent
            </a>
            <button
              type="button"
              className="ag-btn ag-btn-line"
              aria-expanded={scanOpen}
              onClick={() => {
                setScanOpen(true);
                setTimeout(() => document.getElementById('hero-prompt')?.focus(), 50);
              }}
            >
              Scan a wallet
            </button>
          </div>
          {scanOpen && <Prompt {...promptProps} id="hero-prompt" />}

          {answer?.kind === 'scan-pending' && (
            <div className="ag-answer" aria-live="polite">
              <span className="tag">pq_scan_exposure · reading chains…</span>
            </div>
          )}
          {answer?.kind === 'scan' && (
            <div className="ag-answer" aria-live="polite">
              <span className="tag">pq_scan_exposure · live</span>
              <p style={{ margin: '8px 0 0', fontSize: 18, color: 'var(--ag-ink)' }}>
                {answer.data.exposed === null ? 'Could not tell.' : answer.data.exposed ? 'Exposed.' : answer.data.risk === 'contract' ? 'Contract account.' : 'Not exposed yet.'}{' '}
                <span style={{ color: 'var(--ag-mute)' }}>
                  {answer.data.reasons[0]} {answer.data.advice}
                </span>
              </p>
              <pre>{answer.data.checks.map((c) => `${c.source}: ${c.detail}`).join('\n')}</pre>
            </div>
          )}
          {answer?.kind === 'scan-offline' && (
            <div className="ag-answer" aria-live="polite">
              <span className="tag">pq_scan_exposure · api offline</span>
              <p style={{ margin: '8px 0 0' }}>The Noxium Vault API is not running on {API_URL}. Start apps/api to scan live chains.</p>
            </div>
          )}
          {answer?.kind === 'tool' && (
            <div className="ag-answer" aria-live="polite">
              <span className="tag">your agent would call · preview</span>
              <pre>{JSON.stringify({ tool: answer.data.tool, arguments: answer.data.args }, null, 2)}</pre>
            </div>
          )}
          <p className="ag-tagline">Sign offline. Cap the agent. Evacuate on cue.</p>
        </section>

        {/* demo */}
        <section id="demo" className="ag-section" style={{ paddingTop: 24 }}>
          <div className="ag-tabs" role="tablist" aria-label="Demo">
            {(Object.keys(DEMOS) as DemoKey[]).map((k) => (
              <button key={k} role="tab" aria-selected={demo === k} className="ag-tab" onClick={() => setDemo(k)}>
                {k}
              </button>
            ))}
          </div>
          <div className="ag-demo">
            <div className="ag-card ag-win">
              <div className="ag-winbar">
                <span className="ag-lights">
                  <i />
                  <i />
                  <i />
                </span>
                <span>{d.title}</span>
              </div>
              <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 14, paddingTop: 20 }}>
                <div className="ag-bubble">{d.ask}</div>
                <p style={{ margin: 0, color: 'var(--ag-ink)', fontSize: 15 }}>{d.reply}</p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minHeight: 118 }}>
                  {d.steps.slice(0, step).map((s, i) => (
                    <div key={s} className={`ag-check ${i === d.steps.length - 1 ? 'hot' : ''}`}>
                      <Check />
                      {s}
                    </div>
                  ))}
                </div>
                <div className="ag-mini">
                  <span style={{ flex: 1 }}>Describe a task or ask anything</span>
                  <span className="ag-send" style={{ width: 36, height: 36, background: '#4a4d57' }} aria-hidden="true">
                    <Up />
                  </span>
                </div>
              </div>
            </div>

            <div className="ag-card ag-win">
              <div className="ag-winbar" style={{ justifyContent: 'space-between' }}>
                <span>{d.panel}</span>
                <span style={{ color: 'var(--ag-mute)', fontWeight: 400, fontSize: 14 }}>{revoked ? 'allowance revoked' : 'chain 46630'}</span>
              </div>
              <div className="ag-screen">
                <div className="ag-sheet">
                  {demo === 'Agent' && (
                    <table>
                      <thead>
                        <tr>
                          <th>Time</th>
                          <th>To</th>
                          <th>USDG</th>
                          <th>Left today</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td>09:14</td>
                          <td>news-api</td>
                          <td>0.50</td>
                          <td>9.50</td>
                        </tr>
                        <tr>
                          <td>11:02</td>
                          <td>quant-feed</td>
                          <td>1.10</td>
                          <td>8.40</td>
                        </tr>
                        {step >= 3 && (
                          <tr style={{ background: 'rgba(255, 138, 176, 0.14)' }}>
                            <td>13:40</td>
                            <td>rwa-signals</td>
                            <td>2.40</td>
                            <td>6.00</td>
                          </tr>
                        )}
                        <tr>
                          <td colSpan={2}>Blocked attempts</td>
                          <td colSpan={2}>1 · RecipientNotAllowed</td>
                        </tr>
                      </tbody>
                    </table>
                  )}
                  {demo === 'Vault' && (
                    <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
                      <svg width="108" height="108" viewBox="0 0 21 21" shapeRendering="crispEdges" role="img" aria-label="QR frame">
                        <rect width="21" height="21" fill="#fff" />
                        {Array.from({ length: 441 }, (_, i) => {
                          const x = i % 21, y = Math.floor(i / 21);
                          const finder = (x < 7 && y < 7) || (x > 13 && y < 7) || (x < 7 && y > 13);
                          const fv = finder && (x % 14 === 0 || x % 14 === 6 || y % 14 === 0 || y % 14 === 6 || (x % 14 >= 2 && x % 14 <= 4 && y % 14 >= 2 && y % 14 <= 4));
                          const on = finder ? fv : ((x * 7 + y * 13 + step * 5) * 2654435761) % 5 < 2;
                          return on ? <rect key={i} x={x} y={y} width="1" height="1" fill="#111" /> : null;
                        })}
                      </svg>
                      <div style={{ lineHeight: 1.7 }}>
                        frame {Math.min(step * 3 + 1, 12)} / 12
                        <br />
                        action SET_GUARDIAN
                        <br />
                        nonce 4 · policy 1
                        <br />
                        signer ML-DSA-65
                        <br />
                        network: none
                      </div>
                    </div>
                  )}
                  {demo === 'Guardian' && (
                    <svg viewBox="0 0 300 130" width="100%" role="img" aria-label="Oracle deviation chart crossing the 25 percent threshold">
                      <line x1="0" y1="70" x2="300" y2="70" stroke="#ff8ab0" strokeDasharray="4 4" />
                      <text x="4" y="64" fontSize="9" fill="#ff8ab0">limit 25%</text>
                      <polyline fill="none" stroke="#f4f3ef" strokeWidth="1.6" points={`0,118 40,115 80,117 120,112 160,114 200,108 ${step >= 1 ? '230,40 ' : ''}${step >= 2 ? '260,30 ' : ''}${step >= 3 ? '300,28' : ''}`} />
                      {step >= 3 && <text x="200" y="20" fontSize="10" fill="#f4f3ef">evacuated → cold</text>}
                    </svg>
                  )}
                  {demo === 'Scanner' && (
                    <table>
                      <thead>
                        <tr>
                          <th>Chain</th>
                          <th>Nonce</th>
                          <th>Public key</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td>Robinhood Chain</td>
                          <td>0</td>
                          <td>hidden</td>
                        </tr>
                        {step >= 2 && (
                          <tr style={{ background: 'rgba(255, 138, 176, 0.14)' }}>
                            <td>Ethereum</td>
                            <td>82</td>
                            <td>published</td>
                          </tr>
                        )}
                        {step >= 3 && (
                          <tr>
                            <td>Verdict</td>
                            <td colSpan={2}>exposed</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  )}
                </div>
                <div className="ag-dock" aria-hidden="true">
                  {['#2f6bff', '#ff7a33', '#1f1f1f', '#27b35a', '#3d63ff', '#8a8a8a'].map((c) => (
                    <span key={c} style={{ background: c }} />
                  ))}
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
                <span className="ag-control">
                  {revoked ? 'Agent allowance revoked' : 'Agent has allowance'}
                  <button type="button" onClick={() => setRevoked((r) => !r)}>
                    {revoked ? 'Restore' : 'Revoke'}
                  </button>
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* standards */}
        <section className="ag-section" style={{ gap: 32, paddingTop: 32, paddingBottom: 32 }}>
          <p style={{ margin: 0, fontSize: 15, color: 'var(--ag-ink)' }}>Built on open standards</p>
          <div className="ag-marquee">
            <div className="ag-track">
              {[...STANDARDS, ...STANDARDS].map((s, i) => (
                <span key={i} className="ag-mark" aria-hidden={i >= STANDARDS.length}>
                  {s}
                </span>
              ))}
            </div>
          </div>
        </section>

        {/* use cases */}
        <section id="usecases" className="ag-section">
          <div className="ag-tabs" role="tablist" aria-label="Who it is for">
            {Object.keys(USE_CASES).map((k) => (
              <button key={k} role="tab" aria-selected={uc === k} className="ag-tab" onClick={() => setUc(k)}>
                {k}
              </button>
            ))}
          </div>
          <div className="ag-cards">
            <div className="ag-scroller" ref={scroller}>
              {USE_CASES[uc].map((c) => (
                <article key={uc + c.title} className="ag-card ag-ucard">
                  <h3>{c.title}</h3>
                  <p>{c.body}</p>
                  <Scene id={c.scene} />
                </article>
              ))}
            </div>
            {USE_CASES[uc].length > 3 && (
              <button type="button" className="ag-next" aria-label="Next" onClick={() => scroller.current?.scrollBy({ left: 400, behavior: 'smooth' })}>
                <Arrow />
              </button>
            )}
          </div>
        </section>

        {/* features */}
        <section id="features" className="ag-section" style={{ gap: 44 }}>
          <h2 className="ag-h2 ag-reveal">
            What it guards.
            <br />
            All of it.
          </h2>
          <div className="ag-features">
            {FEATURES.map((f) => (
              <div key={f.title} className="ag-feature ag-reveal">
                <Pixel name={f.icon} size={24} />
                <h3>{f.title}</h3>
                <p>{f.body}</p>
              </div>
            ))}
          </div>
        </section>

        {/* get started */}
        <section id="start" className="ag-section" style={{ gap: 32 }}>
          <h2 className="ag-display">
            Get started with Noxium Vault
          </h2>
          <div className="ag-plans">
            {PATHS.map((p) => (
              <article key={p.name} className="ag-card ag-plan">
                <h3>{p.name}</h3>
                <p>{p.body}</p>
                <div style={{ marginTop: 'auto' }}>
                  <div className="ag-status">
                    {p.status}
                    {p.sub && <small>/{p.sub}</small>}
                  </div>
                  <p style={{ marginTop: 10, minHeight: '2.6em' }}>{p.note}</p>
                  {p.name === 'MCP tools' ? (
                    <button type="button" className="ag-ghost" style={{ marginTop: 16 }} onClick={copyConfig}>
                      {copied ? 'Copied ✓' : p.cta} <Arrow />
                    </button>
                  ) : (
                    <a className="ag-ghost" style={{ marginTop: 16 }} href={p.href}>
                      {p.cta} <Arrow />
                    </a>
                  )}
                </div>
              </article>
            ))}
          </div>
          <p className="ag-note">
            * Testnet software, unaudited. On-chain post-quantum verification uses a mock verifier until the SP1 prover ships. Do not deposit real funds.
          </p>
          <a className="ag-pill ag-pill-dark" href="#top">
            Read the threat model <Arrow />
          </a>
        </section>

        {/* closing slide — one screen: why now, three steps, two exits */}
        <section id="close" className="ag-close" aria-labelledby="close-title">
          <div className="ag-close-body">
            <div className="ag-close-mark" aria-hidden="true" />
            <p className="ag-kicker">Harvest now, decrypt later</p>
            <h2 id="close-title" className="ag-headline ag-close-title">
              Q-day won’t send a warning.
              <br />
              Sign your exit plan today.
            </h2>
            <ol className="ag-steps">
              {[
                ['01', 'Scan', 'See which of your wallets already published a public key.'],
                ['02', 'Move', 'Put savings behind ML-DSA keys that never touch the internet.'],
                ['03', 'Arm', 'Pre-sign the evacuation a guardian fires if a protocol breaks.'],
              ].map(([n, t, d]) => (
                <li key={n}>
                  <span className="ag-step-n">{n}</span>
                  <strong>{t}</strong>
                  <span>{d}</span>
                </li>
              ))}
            </ol>
            <div className="ag-ctas">
              <button
                type="button"
                className="ag-btn ag-btn-solid"
                onClick={() => {
                  setScanOpen(true);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                  setTimeout(() => document.getElementById('hero-prompt')?.focus({ preventScroll: true }), 600);
                }}
              >
                Start with step 01
              </button>
              <button
                type="button"
                className="ag-btn ag-btn-line"
                onClick={() => {
                  setDemo('Guardian');
                  document.getElementById('demo')?.scrollIntoView({ behavior: 'smooth' });
                }}
              >
                Watch an evacuation
              </button>
            </div>
          </div>
          <footer className="ag-footer ag-close-foot">
            <span>noxium vault · Robinhood Chain mainnet 4663 · testnet 46630</span>
            <span>Testnet software · unaudited</span>
          </footer>
        </section>
      </main>

      <div className={`ag-float ${showFloat ? 'show' : ''}`} aria-hidden={!showFloat}>
        <Prompt {...promptProps} id="float-prompt" compact />
      </div>
    </div>
  );
}

