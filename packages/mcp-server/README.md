# @noxium/mcp

[Noxium Vault](https://noxiumvault.org) MCP server that gives Claude Code, Cursor or any MCP client a capped, post-quantum-guarded allowance from a Noxium vault.

## Tools

| Tool | What it does |
|---|---|
| `pq_scan_exposure` | Checks whether an EVM/Bitcoin address has published its public key |
| `pq_pay_x402` | Pays an HTTP 402 invoice from the vault in USDG, inside the on-chain daily cap |
| `pq_qaoa_optimize` | Simulated QAOA basket selection, compared with the classical optimum |
| `pq_encrypt_memory` | ML-KEM-768 sealed notes (agent-readable, or sealed to the vault key) |
| `pq_guardian_evacuate` | Status, rule-based assessment, lockdown, or firing the pre-armed evacuation |

## Config

```json
{
  "mcpServers": {
    "noxium": {
      "command": "npx",
      "args": ["-y", "@noxium/mcp"],
      "env": {
        "NOXIUM_CHAIN_ID": "4663",
        "NOXIUM_RPC_URL": "https://rpc.mainnet.chain.robinhood.com",
        "NOXIUM_VAULT": "0x…",
        "NOXIUM_SESSION_KEY": "/path/to/agent.key",
        "NOXIUM_DAILY_CAP_USDG": "10"
      }
    }
  }
}
```

`NOXIUM_SESSION_KEY` is a path to a file holding the agent's 0x-prefixed private key. The vault, not this server, enforces the cap.

## Guardian daemon

```sh
NOXIUM_VAULT=0x… NOXIUM_GUARDIAN_KEY=guardian.key NOXIUM_EVAC_ORDER=evac.json \
  noxium-guardian --config watch.json [--dry-run] [--once]
```

`NOXIUM_GUARDIAN_KEY` must be the guardian's own key, never the agent session key. The daemon alerts on every withdrawal the vault queues and every agent added or changed (both wait 24 hours on-chain), so a stolen master key is caught before funds can move.

`watch.json` lists monitors (`price-feeds`, `balance`, `paused`, `defillama`) plus thresholds and how many consecutive critical readings fire the order. `NOXIUM_ALERT_WEBHOOK` posts alerts to Discord/Slack-compatible hooks.

`pq_pay_x402` refuses local/private URLs (set `NOXIUM_X402_ALLOW_PRIVATE=1` only for local development) and will not pay twice for the same resource within 24 hours.

## Status

Internally audited (see `AUDIT.md` in the repository); no third-party audit yet. Start with small caps.

MIT licensed.
