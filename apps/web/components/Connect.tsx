'use client';

import '@/app/noxium.css';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3101';
const NETS = {
  testnet: { id: 46630, label: 'Testnet', rpc: 'https://rpc.testnet.chain.robinhood.com', script: 'script/Deploy.s.sol:Deploy', endpoint: 'robinhood_testnet' },
  mainnet: { id: 4663, label: 'Mainnet', rpc: 'https://rpc.mainnet.chain.robinhood.com', script: 'script/DeployMainnet.s.sol:DeployMainnet', endpoint: 'robinhood_mainnet' },
} as const;
type Net = keyof typeof NETS;

const isAddr = (v: string) => /^0x[0-9a-fA-F]{40}$/.test(v.trim());

interface VaultStatus {
  vault: string;
  chainId: number;
  policyVersion: string;
  actionNonce: string;
  recoveryNonce?: string;
  lockedDown: boolean;
  coldAddress: string;
  usdg: string;
  usdgBalance: string;
  nativeBalanceWei: string;
}

function Copy({ text }: { text: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className="cx-copy"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
        } catch {}
        setOk(true);
        setTimeout(() => setOk(false), 1500);
      }}
    >
      {ok ? 'Copied' : 'Copy'}
    </button>
  );
}

function Code({ children }: { children: string }) {
  return (
    <div className="cx-code">
      <pre>{children}</pre>
      <Copy text={children} />
    </div>
  );
}

function Step({ n, title, done, children }: { n: number; title: string; done?: boolean; children: ReactNode }) {
  return (
    <section className={`ag-card cx-step ${done ? 'is-done' : ''}`} aria-labelledby={`s${n}`}>
      <header>
        <span className="cx-n">{done ? '✓' : String(n).padStart(2, '0')}</span>
        <h2 id={`s${n}`}>{title}</h2>
      </header>
      <div className="cx-body">{children}</div>
    </section>
  );
}

export default function Connect() {
  const [net, setNet] = useState<Net>('testnet');
  const [api, setApi] = useState<{ ok: boolean; chainId?: number; verifierMode?: string } | null>(null);
  const [vaultIn, setVaultIn] = useState('');
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [statusErr, setStatusErr] = useState('');
  const [agent, setAgent] = useState('');
  const [cap, setCap] = useState('10');
  const [recipients, setRecipients] = useState('');
  const [pasted, setPasted] = useState('');
  const [relay, setRelay] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [keyPath, setKeyPath] = useState('~/.noxium/agent.key');
  const N = NETS[net];

  useEffect(() => {
    fetch(`${API}/health`)
      .then((r) => r.json())
      .then((j) => setApi({ ok: true, ...j }))
      .catch(() => setApi({ ok: false }));
  }, []);

  const loadStatus = async () => {
    setStatusErr('');
    setStatus(null);
    if (!isAddr(vaultIn)) return setStatusErr('That is not an address.');
    try {
      const r = await fetch(`${API}/vault/${vaultIn.trim()}`);
      const j = await r.json();
      if (!r.ok) return setStatusErr(j.error ?? `HTTP ${r.status}`);
      setStatus(j);
    } catch {
      setStatusErr(`The Noxium API is not reachable at ${API}.`);
    }
  };

  const vault = status?.vault ?? (isAddr(vaultIn) ? vaultIn.trim() : '[VAULT_ADDRESS]');
  const chainId = status?.chainId ?? N.id;
  const capUnits = String(Math.round(Number(cap || 0) * 1e6));
  const recips = recipients
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(isAddr);

  const signCmd = useMemo(() => {
    const params = JSON.stringify({ agent: isAddr(agent) ? agent.trim() : '[AGENT_ADDRESS]', dailyCap: capUnits, restrictRecipients: recips.length > 0, recipients: recips });
    return `noxium-vault sign --action ADD_AGENT \\\n  --params '${params}' \\\n  --chain-id ${chainId} --vault ${vault} \\\n  --nonce ${status?.actionNonce ?? '[NONCE]'} --policy ${status?.policyVersion ?? '[POLICY]'}`;
  }, [agent, capUnits, recips, chainId, vault, status]);

  const submit = async () => {
    setRelay(null);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(pasted);
    } catch {
      return setRelay({ ok: false, text: 'Paste the JSON that `noxium-vault sign` printed.' });
    }
    setBusy(true);
    try {
      const r = await fetch(`${API}/relay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, vault, submit: true }) });
      const j = await r.json();
      setRelay(r.ok ? { ok: true, text: `Done: ${j.submitted} sent in ${j.vaultTx}` } : { ok: false, text: j.error ?? `HTTP ${r.status}` });
      if (r.ok) loadStatus();
    } catch {
      setRelay({ ok: false, text: `The Noxium API is not reachable at ${API}.` });
    } finally {
      setBusy(false);
    }
  };

  const mcp = JSON.stringify(
    {
      mcpServers: {
        noxium: {
          command: 'npx',
          args: ['-y', '@noxium/mcp'],
          env: { NOXIUM_CHAIN_ID: String(chainId), NOXIUM_RPC_URL: N.rpc, NOXIUM_VAULT: vault, NOXIUM_SESSION_KEY: keyPath, NOXIUM_DAILY_CAP_USDG: cap || '0' },
        },
      },
    },
    null,
    2,
  );

  const watch = JSON.stringify(
    {
      intervalSec: 60,
      confirmations: 2,
      thresholds: { oracleDeviationPct: 25, tvlDropPct: 30, unexpectedOutflowUsd: 1000000 },
      monitors: [
        { type: 'price-feeds', name: 'ETH/USD vs backup', primary: '[FEED_A]', reference: '[FEED_B]', maxStalenessSec: 3600 },
        { type: 'paused', name: 'lending pool', target: '[POOL_ADDRESS]' },
        { type: 'defillama', name: 'protocol TVL', slug: '[DEFILLAMA_SLUG]' },
      ],
    },
    null,
    2,
  );

  return (
    <div className="ag">
      <div className="ag-bg" aria-hidden="true" />
      <header className="ag-nav is-small">
        <nav className="ag-bar" aria-label="Main">
          <a href="/" className="ag-logo" aria-label="Noxium Vault home">
            <span className="ag-logo-mark" aria-hidden="true" />
            <span className="ag-word">NOXIUM VAULT</span>
          </a>
          <div className="ag-links">
            <a href="/#demo">Tools</a>
            <a href="/#features">Security</a>
          </div>
          <span className="ag-nav-cta" aria-current="page">
            Connect
          </span>
        </nav>
      </header>

      <main className="ag-main cx">
        <div className="cx-head">
          <h1 className="ag-headline cx-title">Connect your agent</h1>
          <p className="ag-sub">Six steps. Secrets stay on your offline machine; this page only builds commands and reads public chain state.</p>
          <div className="ag-tabs" role="tablist" aria-label="Network">
            {(Object.keys(NETS) as Net[]).map((k) => (
              <button key={k} role="tab" aria-selected={net === k} className="ag-tab" onClick={() => setNet(k)}>
                {NETS[k].label} · {NETS[k].id}
              </button>
            ))}
          </div>
          <p className="cx-api">
            API {api === null ? 'checking…' : api.ok ? `online · chain ${api.chainId} · verifier ${api.verifierMode}` : `offline (${API})`}
          </p>
          {net === 'mainnet' && (
            <p className="cx-warn">
              Mainnet deploys the on-chain SLH-DSA verifier with real USDG and refuses mocks. Fund the vault only after the internal audit.
            </p>
          )}
        </div>

        <Step n={1} title="Make your keys offline">
          <p>On a laptop with Wi-Fi off. Write the 24 words on paper; pick a different 25th word for the decoy vault. All three keys are SLH-DSA (hash-based), so the chain checks every signature itself.</p>
          <Code>{`noxium-vault new\nnoxium-vault keys --out keys.json`}</Code>
          <p className="cx-mute">Copy only the three commitments (masterKey, recoveryKey, duressKey) to your online machine.</p>
        </Step>

        <Step n={2} title={`Deploy the vault on ${N.label.toLowerCase()}`}>
          <Code>
            {net === 'testnet'
              ? `cd packages/contracts\nMASTER_KEY=0x… RECOVERY_KEY=0x… DURESS_KEY=0x… COLD_ADDRESS=0x… \\\nforge script ${N.script} --rpc-url ${N.endpoint} --account deployer --broadcast`
              : `cd packages/contracts\nexport ROBINHOOD_MAINNET_RPC=https://rpc.mainnet.chain.robinhood.com\nUSDG_ADDRESS=0x… \\\nMASTER_KEY=0x… RECOVERY_KEY=0x… DURESS_KEY=0x… COLD_ADDRESS=0x… \\\nforge script ${N.script} --rpc-url ${N.endpoint} --account deployer --broadcast`}
          </Code>
          <p className="cx-mute">
            <code>--account deployer</code> uses an encrypted Foundry keystore (<code>cast wallet import deployer --interactive</code>), so no private key ever sits in your shell history.
          </p>
        </Step>

        <Step n={3} title="Check the vault" done={!!status}>
          <div className="cx-row">
            <input className="cx-input" placeholder="Vault address 0x…" value={vaultIn} onChange={(e) => setVaultIn(e.target.value)} spellCheck={false} aria-label="Vault address" />
            <button type="button" className="ag-btn ag-btn-solid ag-btn-sm" onClick={loadStatus}>
              Read
            </button>
          </div>
          {statusErr && <p className="cx-err">{statusErr}</p>}
          {status && (
            <dl className="cx-grid">
              <div>
                <dt>USDG held</dt>
                <dd>{status.usdgBalance}</dd>
              </div>
              <div>
                <dt>State</dt>
                <dd>{status.lockedDown ? 'Locked down' : 'Active'}</dd>
              </div>
              <div>
                <dt>Next nonce</dt>
                <dd>
                  {status.actionNonce}
                  {status.recoveryNonce !== undefined && <span className="cx-sub"> · recovery {status.recoveryNonce}</span>}
                </dd>
              </div>
              <div>
                <dt>Policy</dt>
                <dd>v{status.policyVersion}</dd>
              </div>
              <div className="wide">
                <dt>Cold address</dt>
                <dd>{status.coldAddress}</dd>
              </div>
            </dl>
          )}
        </Step>

        <Step n={4} title="Give your agent a budget" done={relay?.ok}>
          <p>
            Create the agent&apos;s session key: <code>cast wallet new</code>, save the private key to <code>{keyPath}</code>, then paste its address here.
          </p>
          <div className="cx-row">
            <input className="cx-input" placeholder="Agent address 0x…" value={agent} onChange={(e) => setAgent(e.target.value)} spellCheck={false} aria-label="Agent address" />
            <label className="cx-cap">
              <span>USDG / day</span>
              <input className="cx-input" inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value.replace(/[^0-9.]/g, ''))} aria-label="Daily cap in USDG" />
            </label>
          </div>
          <input className="cx-input" placeholder="Allowed recipients (optional, comma separated)" value={recipients} onChange={(e) => setRecipients(e.target.value)} spellCheck={false} aria-label="Allowed recipients" />
          <p className="cx-mute">Sign this on the offline machine{status ? ' (nonce and policy filled from the chain)' : ' (read the vault in step 3 to fill nonce and policy)'}:</p>
          <Code>{signCmd}</Code>
          <p className="cx-mute">Carry the JSON it prints to this machine (USB stick, or add --qr and scan the frames), paste it here. The relayer checks the post-quantum signature and the digest, then sends it.</p>
          <textarea className="cx-input cx-area" rows={4} placeholder='{"action":"ADD_AGENT","params":{…},"signed":{…}}' value={pasted} onChange={(e) => setPasted(e.target.value)} spellCheck={false} aria-label="Signed action JSON" />
          <button type="button" className="ag-btn ag-btn-solid ag-btn-sm" onClick={submit} disabled={busy || !pasted.trim()}>
            {busy ? 'Sending…' : 'Verify and send'}
          </button>
          {relay && <p className={relay.ok ? 'cx-ok' : 'cx-err'}>{relay.text}</p>}
        </Step>

        <Step n={5} title="Plug it into Claude or Cursor">
          <label className="cx-cap wide">
            <span>Session key file</span>
            <input className="cx-input" value={keyPath} onChange={(e) => setKeyPath(e.target.value)} spellCheck={false} aria-label="Session key file path" />
          </label>
          <Code>{mcp}</Code>
          <p className="cx-mute">Claude Code: save as <code>.mcp.json</code> in your project. Cursor: Settings → MCP → Add.</p>
        </Step>

        <Step n={6} title="Keep a guardian awake">
          <p>
            Arm an evacuation (<code>noxium-vault evac --cold … --tokens {status?.usdg ?? 'USDG'}</code>, then send it with the box in step 4), add the guardian with <code>SET_GUARDIAN</code>, and run the watcher on a server:
          </p>
          <Code>{watch}</Code>
          <Code>{`NOXIUM_CHAIN_ID=${chainId} NOXIUM_RPC_URL=${N.rpc} NOXIUM_VAULT=${vault} \\\nNOXIUM_GUARDIAN_KEY=~/.noxium/guardian.key NOXIUM_EVAC_ORDER=evac.json \\\nnoxium-guardian --config watch.json --dry-run`}</Code>
          <p className="cx-mute">Drop --dry-run once the readings look right. The order can only pay your cold address, so a stolen guardian key cannot redirect funds.</p>
        </Step>
      </main>
    </div>
  );
}
