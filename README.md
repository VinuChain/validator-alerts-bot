# VinuChain validator alerts

Posts VinuChain mainnet validator alerts into the Telegram topic
[t.me/VinuChain/23](https://t.me/VinuChain/23) as `@VinuChainValidatorAlertsBot`.

| Alert | When |
| --- | --- |
| 🔴 Validator Down | A sealed epoch shows 30 minutes or more offline |
| 🟠 Validator Still Down | Every 24 hours while it stays offline |
| 🟢 Validator Back Online | A sealed epoch shows no offline time again |
| ⚫ Validator Deactivated | The staking contract removes it (offline too long, double signing, withdrawal) |
| 🔵 Validator Reactivated | A removed validator is reactivated |
| 🆕 New Validator | A validator is created |
| 🚨 VinuChain may have stopped | The public RPC shows no new block for 30 minutes (and again when blocks return) |

A validator alert tags the validator's Telegram contact when its published record
has a Telegram username link as its contact or website. The chain (StakerInfo)
holds only the address of that record; whoever controls the file there can change
it at any time, and can name any username. So the message says the validator set
it, and bots and handles that look like this group or its staff are never tagged.
Telegram only notifies people who are members of the group.

Names and contacts are read through the staking site's API on vinuchain.org, which
caches them for 15 minutes. If it does not answer, the alert goes out without them.
A new validator usually publishes its record after it is created, so its "New
Validator" message often has no name or tag.

A down alert also shows the validator's share of stake, how long is left before it
is removed, and a warning once 20% or more of the stake is offline.

The chain records offline time only when an epoch is sealed, about every 4 hours.
A down alert can arrive about 4.5 hours after the outage began, plus any delay in
GitHub's schedule, and a back-online alert about 4 hours late. An outage that
starts and ends between two seals is never reported.

If a third of the stake goes offline the chain stops and seals no more epochs. The
stopped-chain alert covers that. It also fires if only the public RPC node is stuck,
which is why it says "may". If the RPC is unreachable, or behind what the bot has
already seen, the run fails and posts no new alerts; messages left from an earlier
run are still sent.

## How it runs

`.github/workflows/alerts.yml` runs about every 10 minutes (GitHub can be late).
What has already been reported, and any message Telegram has not accepted yet, is
kept in `state.json` on the `state` branch.

Each run saves its messages to that branch before posting them, so if GitHub
refuses the save, nothing is posted. A message is retried until Telegram accepts it,
unless Telegram says its text can never be accepted: then it is logged and dropped.
A message is posted twice if Telegram accepts it but the reply is lost, or if the
save after sending fails.

A failed run shows as failed in the Actions tab. GitHub disables schedules in public
repositories after 60 days without repository activity, so if the topic goes quiet,
check that the workflow is still enabled.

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
| `NAMES_URL` | the validator-metadata API on vinuchain.org |
| `EXPLORER_URL` | `https://mainnet.vinuexplorer.org` |
| `STATE_FILE` | `state.json` |
| `POLL_SECONDS` | `60` |
| `OFFLINE_THRESHOLD_SECONDS` | `1800` |
| `REMINDER_HOURS` | `24` |
| `STALL_MINUTES` | `30` |
