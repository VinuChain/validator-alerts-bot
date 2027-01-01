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
it, and bots and obvious lookalikes of this group or its staff are not tagged.
Telegram only notifies people who are members of the group.

Names and contacts are read through the staking site's API on vinuchain.org, which
caches them for 15 minutes. If it does not answer, the alert goes out without them.
A new validator usually publishes its record after it is created, so its "New
Validator" message often has no name or tag.

A down alert also shows the validator's share of stake, how long is left before it
is removed, and a warning once 20% or more of the stake is offline.

The chain records offline time only when an epoch is sealed, about every 4 hours.
A down alert can arrive about 4.5 hours after the outage began, and a back-online
alert about 4 hours late, while the chain of runs described below is unbroken. An
outage that starts and ends between two seals is never reported.

If a third of the stake goes offline the chain stops and seals no more epochs. The
stopped-chain alert covers that. It also fires if only the public RPC node is stuck,
which is why it says "may". If the RPC is unreachable, or behind what the bot has
already seen, that check fails and posts no new alerts; messages left from an earlier
check are still sent.

## How it runs

A live run of `.github/workflows/alerts.yml` checks about every 10 minutes for 5.5
hours, then starts the next run. GitHub's own schedule proved too unreliable to do
this: it ran frequent schedules only every few hours. The hourly schedule that is
left only restarts the chain if it breaks, so a break can go unnoticed for hours.

What has already been reported, and any message Telegram has not accepted yet, is
kept in `state.json` on the `state` branch. Each check saves its messages to that
branch before posting them, so if GitHub refuses the save, nothing is posted. A
message is retried until Telegram accepts it, unless Telegram says its text can never
be accepted: then it is logged and dropped. A message is posted twice if Telegram
accepts it but the reply is lost, or if the save after sending fails.

A run shows as failed in the Actions tab if its last check failed, or if a send to
Telegram failed or a message was dropped at any point in it; other failed checks show
as warnings. A failed run also opens the issue "Validator alerts: a run failed",
assigned to the repository variable `ALERT_ASSIGNEE`. Until it is closed, later
failures are noted on it at most once a day, except a dropped or unsent alert, which
is noted every time.

A run hands over early after six failed checks in a row, or within one check of a
change to `main`. It also does so, without counting as failed, when someone else has
pushed to `state`. A run that never reaches the end of its loop (it could not start,
or timed out) is replaced after 10 minutes.

The `state` branch gains a commit at almost every check, about 50,000 small ones a
year. GitHub disables scheduled workflows in public repositories after 60 days without
repository activity, and a disabled workflow cannot start the next run either, so if
the topic goes quiet, check that the workflow is enabled and has a run in progress.

- The token is the repository secret `TELEGRAM_BOT_TOKEN`.
- Actions → Validator alerts → Run workflow does a dry run by default. With dry run
  off it starts the chain, if it is not already going.
- To stop the alerts, disable that workflow first and then cancel its pending run and
  the one in progress. Disabling alone does not stop runs that already exist.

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
