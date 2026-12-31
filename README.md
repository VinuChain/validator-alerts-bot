# VinuChain validator alerts

Posts VinuChain mainnet validator alerts into the Telegram topic
[t.me/VinuChain/23](https://t.me/VinuChain/23) as `@VinuChainValidatorAlertsBot`.

| Alert | When |
| --- | --- |
| 🔴 Validator Down | A sealed epoch shows 30 minutes or more offline |
| 🟠 Validator Still Down | Every 24 hours while it stays offline |
| 🟢 Validator Back Online | The next sealed epoch after it returns |
| ⚫ Validator Deactivated | The staking contract removes it (offline too long, double signing, withdrawal) |
| 🆕 New Validator | A validator is created |

A down alert also shows the validator's share of stake, how long is left before it
is removed, and a warning once 20% or more of the stake is offline.

The chain records offline time only when an epoch is sealed, about every 4 hours,
so a down or back-online alert can arrive up to 4 hours after the fact. If a third
of the stake goes offline the chain stops, no epoch is sealed, and this bot says
nothing.

## How it runs

`.github/workflows/alerts.yml` runs about every 10 minutes (GitHub can be late).
What has already been reported is kept in `state.json` on the `state` branch.

- The token is the repository secret `TELEGRAM_BOT_TOKEN`.
- Actions → Validator alerts → Run workflow does a dry run by default.
- To stop the alerts, disable that workflow.

## Run it elsewhere

Node 20 or later, no dependencies.

```sh
npm test
npm run dry-run                                  # prints, sends nothing, needs no token
TELEGRAM_BOT_TOKEN_FILE=/path/to/token npm start # polls every minute
```

| Variable | Default |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` or `TELEGRAM_BOT_TOKEN_FILE` | required |
| `TELEGRAM_CHAT_ID` / `TELEGRAM_THREAD_ID` | `@VinuChain` / `23` |
| `RPC_URL` | `https://rpc.vinuchain.org` |
| `STATE_FILE` | `state.json` |
| `POLL_SECONDS` | `60` |
| `OFFLINE_THRESHOLD_SECONDS` | `1800` |
| `REMINDER_HOURS` | `24` |
