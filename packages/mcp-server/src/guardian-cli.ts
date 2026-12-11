#!/usr/bin/env node
/**
 * noxium-guardian — runs the guardian watcher as a daemon.
 *
 *   noxium-guardian --config watch.json [--dry-run] [--once]
 *
 * env: NOXIUM_RPC_URL, NOXIUM_CHAIN_ID, NOXIUM_VAULT, NOXIUM_EVAC_ORDER,
 *      NOXIUM_GUARDIAN_KEY (its own key, never the agent's), NOXIUM_ALERT_WEBHOOK (optional)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { noxiumVaultAbi } from '@noxium/vault';
import { clients, loadConfig, requireVault } from './config.js';
import { loadOrder } from './tools/guardian.js';
import { GuardianWatcher, WithdrawalWatch, parseWatchConfig, type TickResult } from './watcher.js';

function arg(name: string) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}
const has = (f: string) => process.argv.includes(f);
const log = (...a: unknown[]) => console.error(new Date().toISOString(), ...a);

async function alert(text: string) {
  const url = process.env.NOXIUM_ALERT_WEBHOOK;
  if (!url) return;
  try {
    // `content` for Discord, `text` for Slack-compatible hooks
    await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: text, text }), signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    log('alert webhook failed:', (e as Error).message);
  }
}

async function main() {
  const cfgPath = arg('--config');
  if (!cfgPath) throw new Error('usage: noxium-guardian --config watch.json [--dry-run] [--once]');
  const watch = parseWatchConfig(JSON.parse(readFileSync(cfgPath, 'utf8')));
  // The guardian key must be separate from the agent session key (audit L4).
  if (process.env.NOXIUM_GUARDIAN_KEY && process.env.NOXIUM_GUARDIAN_KEY === process.env.NOXIUM_SESSION_KEY) throw new Error('NOXIUM_GUARDIAN_KEY must not be the agent session key');
  const env = { ...process.env, NOXIUM_SESSION_KEY: process.env.NOXIUM_GUARDIAN_KEY };
  const cfg = loadConfig(env);
  const vault = requireVault(cfg);
  if (!cfg.evacOrderPath) throw new Error('NOXIUM_EVAC_ORDER is not set (path to the JSON from `noxium-vault evac`)');
  const order = loadOrder(cfg.evacOrderPath);
  const { pub, wallet, account } = clients(cfg);
  const dryRun = has('--dry-run');
  if (!dryRun && (!wallet || !account)) throw new Error('NOXIUM_GUARDIAN_KEY is not set (or pass --dry-run)');

  const read = <T>(functionName: string, args: unknown[] = []) => pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName, args } as never) as Promise<T>;

  const watcher = new GuardianWatcher(
    watch,
    { pub, fetch, now: () => Math.floor(Date.now() / 1000) },
    order,
    {
      precheck: async () => {
        const [armed, isGuardian, policy, cold] = await Promise.all([
          read<boolean>('armedEvacuations', [order.orderHash]),
          read<boolean>('guardians', [account!.address]),
          read<bigint>('policyVersion'),
          read<string>('coldAddress'),
        ]);
        if (!armed) return 'evacuation order is not armed on-chain';
        if (!isGuardian) return `${account!.address} is not a guardian of this vault`;
        if (BigInt(policy) !== order.order.policyVersion) return `order is for policy ${order.order.policyVersion}, vault is at ${policy}`;
        if (cold.toLowerCase() !== order.order.coldAddress.toLowerCase()) return 'order cold address no longer matches the vault';
        return null;
      },
      fire: async (o) => {
        const hash = await wallet!.writeContract({ address: vault, abi: noxiumVaultAbi, functionName: 'triggerEvacuation', args: [o], account: account!, chain: wallet!.chain });
        const r = await pub.waitForTransactionReceipt({ hash });
        if (r.status !== 'success') throw new Error(`evacuation tx reverted: ${hash}`);
        return hash;
      },
    },
    { dryRun },
  );

  log(`watching vault ${vault} on chain ${cfg.chainId}: ${watch.monitors.length} monitor(s), every ${watch.intervalSec}s, ${watch.confirmations} confirmation(s)${dryRun ? ', DRY RUN' : ''}`);
  let lastSeverity = 'none';
  const report = async (r: TickResult) => {
    for (const x of r.readings) log(`  ${x.ok ? '·' : '!'} ${x.monitor}: ${x.detail}`);
    log(`severity=${r.assessment.severity} action=${r.action}${r.reason ? ` (${r.reason})` : ''}${r.txHash ? ` tx=${r.txHash}` : ''}`);
    if (r.assessment.severity !== lastSeverity && r.assessment.severity !== 'none') await alert(`Noxium guardian: ${r.assessment.severity} on ${vault}\n${r.assessment.triggers.join('\n')}`);
    if (r.action === 'fired') await alert(`Noxium guardian EVACUATED ${vault} to ${order.order.coldAddress}\ntx ${r.txHash}`);
    if (r.degradedStreak === 3) await alert(`Noxium guardian DEGRADED on ${vault}: cannot read ${r.readings.filter((x) => !x.ok).map((x) => x.monitor + ' (' + x.detail + ')').join(', ')}`);
    if (r.action === 'blocked') await alert(`Noxium guardian could NOT evacuate ${vault}: ${r.reason}`);
    lastSeverity = r.assessment.severity;
  };

  const withdrawals = new WithdrawalWatch(read);
  // resume from the last block checked, so an agent added while the daemon was down is still reported
  const stateFile = join(cfg.home, `guardian-${vault.toLowerCase()}.json`);
  const saved = existsSync(stateFile) ? BigInt(JSON.parse(readFileSync(stateFile, 'utf8')).nextBlock ?? 0) : 0n;
  let agentsFrom = saved > 0n ? saved : await pub.getBlockNumber();
  for (;;) {
    try {
      // a new or changed agent cannot pay for 24h: alert so a stolen master key is caught in time
      const head = await pub.getBlockNumber();
      if (head >= agentsFrom) {
        const to = head - agentsFrom > 10_000n ? agentsFrom + 10_000n : head; // stay under RPC log-range limits
        const added = await pub.getContractEvents({ address: vault, abi: noxiumVaultAbi, eventName: 'AgentAdded', fromBlock: agentsFrom, toBlock: to });
        for (const ev of added) {
          const a = ev.args as { agent: string; dailyCap: bigint; activeFrom: bigint };
          const when = new Date(Number(a.activeFrom) * 1000).toISOString();
          log(`agent added/changed: ${a.agent} cap ${a.dailyCap}, can pay from ${when}`);
          await alert(`Noxium vault ${vault}: agent ${a.agent} added or changed (daily cap ${a.dailyCap} base units), can pay from ${when}.\nIf you did not sign this, lock the vault and rotate keys now.`);
        }
        agentsFrom = to + 1n;
        mkdirSync(cfg.home, { recursive: true });
        writeFileSync(stateFile, JSON.stringify({ nextBlock: agentsFrom.toString() }));
      }

      for (const w of await withdrawals.check()) {
        const when = new Date(w.readyAt * 1000).toISOString();
        log(`queued withdrawal #${w.id}: ${w.amount} of ${w.token} to ${w.to}, executable from ${when}`);
        await alert(`Noxium vault ${vault}: withdrawal #${w.id} queued to ${w.to} (${w.amount} base units of ${w.token}), executable from ${when}.\nIf you did not sign this, lock the vault now (duress canary or guardian lockdown).`);
      }
    } catch (e) {
      log('agent/withdrawal check failed:', (e as Error).message.split('\n')[0]);
    }
    try {
      const r = await watcher.tick();
      await report(r);
      if (r.action === 'fired') {
        log('evacuation sent; exiting.');
        return;
      }
    } catch (e) {
      log('tick failed:', (e as Error).message.split('\n')[0]);
    }
    if (has('--once')) return;
    await new Promise((res) => setTimeout(res, watch.intervalSec * 1000));
  }
}

main().catch((e) => {
  log((e as Error).message);
  process.exit(1);
});
