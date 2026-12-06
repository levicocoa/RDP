# weirdlybot

Discord bot with **per-channel smart chat**. Run `/enablechat` in a channel and the bot
starts reading messages there: it looks at recent context and decides whether someone is
talking **to it**, then replies only when it is. Built to run on **Railway**.

## One-time Discord setup

1. Create an application at <https://discord.com/developers/applications>.
2. **Bot → Reset Token** → copy the token (this is `DISCORD_TOKEN`).
3. **Bot → Privileged Gateway Intents → enable MESSAGE CONTENT INTENT** ← required,
   otherwise the bot cannot read what people say.
4. Invite the bot with this URL (replace `CLIENT_ID`, also shown in OAuth2 → Client ID):

   ```
   https://discord.com/oauth2/authorize?client_id=CLIENT_ID&scope=bot%20applications.commands&permissions=84992
   ```

   (84992 = View Channel + Send Messages + Embed Links + Read Message History.)

## Deploy on Railway

1. Push this repo to GitHub.
2. On <https://railway.app>: **New Project → Deploy from GitHub Repo** → pick the repo.
   Railway auto-detects Node and runs `npm start` (see `Procfile`).
3. In the service's **Variables** tab set:

   | Variable | Required | What it is |
   |---|---|---|
   | `DISCORD_TOKEN` | yes | Bot token from the Discord developer portal |
   | `AI_API_KEY` | recommended | Grok/xAI API key — enables the smart decide-and-reply brain. (`GROK_API_KEY`, `XAI_API_KEY`, `OPENAI_API_KEY` also work.) |
   | `DISCORD_GUILD_ID` | optional | Your server ID → slash commands register instantly there instead of globally |
   | `AI_BASE_URL` | optional | Default `https://api.x.ai/v1` (set to any OpenAI-compatible API) |
   | `AI_MODEL` | optional | Default `grok-4.3` |
   | `AI_REASONING_EFFORT` | optional | e.g. `low` — cheaper/faster replies if the API supports it |
   | `BOT_NAME` | optional | Name the bot uses in chat, default `WeirdlyBot` |
   | `DATA_FILE` | optional | Where enabled channels are stored (default `./data/enabled-channels.json`) |

4. Deploy. The health endpoint at `/` returns `ok` so Railway sees the service healthy.

Without an AI key the bot still works: it responds to direct mentions, replies to its
messages, and anything naming it — and tells you to set `AI_API_KEY`.

## Usage

| Command | Effect |
|---|---|
| `/enablechat` | Bot starts reading this channel and replying when it thinks someone is talking to it (needs **Manage Channels**) |
| `/disablechat` | Turns it off for this channel |
| `/chatstatus` | Shows whether it's on here |

How it decides: every message in an enabled channel triggers one AI call with the last
~12 messages as context. The model answers `{"directed": true/false, "reply": ...}` —
mentions/replies to the bot always count as directed. Non-directed chatter is ignored.

## Local development

```sh
npm install
cp .env.example .env   # fill in DISCORD_TOKEN etc.
npm start
```

## Note on persistence

Railway's filesystem is ephemeral: the list of enabled channels (`data/`) resets on every
redeploy. Re-run `/enablechat` after deploys, or mount a Railway **Volume** on `/app/data`
and set `DATA_FILE=/app/data/enabled-channels.json` to persist it.
