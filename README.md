# weirdlybot

Discord bot with **per-channel smart chat**. Run `/enablechat` in a channel and the bot
starts reading messages there: it looks at recent context and decides whether someone is
talking **to it**, then replies only when it is. Built to run on **Railway**.

The AI brain is preconfigured: **GPT-6.1 Sol** through the **xingchi API**
(`https://api.xingchiapi.com/v1`, OpenAI Responses API) with the key hardcoded in
`src/ai.js` — it works with zero AI setup.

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
   | `DISCORD_GUILD_ID` | optional | Your server ID → slash commands register instantly there instead of globally |
   | `AI_BASE_URL` | optional | Default `https://api.xingchiapi.com/v1` (preconfigured; override for another OpenAI-style API) |
   | `AI_MODEL` | optional | Default `gpt-6.1-sol` |
   | `AI_API_KEY` | optional | Preconfigured xingchi key hardcoded in `src/ai.js` — set this to use your own key |
   | `AI_API_STYLE` | optional | `responses` (default, OpenAI Responses API) or `chat` (chat completions) |
   | `AI_REASONING_EFFORT` | optional | Default `low` (GPT-6.1 Sol's minimum) — set empty to omit |
   | `BOT_NAME` | optional | Name the bot uses in chat, default `WeirdlyBot` |
   | `DATA_FILE` | optional | Where enabled channels are stored (default `./data/enabled-channels.json`) |

4. Deploy. The health endpoint at `/` returns `ok` so Railway sees the service healthy.

Note: the API key is committed in `src/ai.js` because that's how you wanted it — anyone
who can read the repo can read the key. Set `AI_API_KEY` in Railway Variables (or rotate
the key) if you ever want it out of the code.

## Usage

| Command | Effect |
|---|---|
| `/enablechat` | Bot starts reading this channel and replying when it thinks someone is talking to it (needs **Manage Channels**) |
| `/disablechat` | Turns it off for this channel |
| `/chatstatus` | Shows whether it's on here |

How it decides: every message in an enabled channel triggers one AI call with the last
~12 messages as context. The model answers `{"directed": true/false, "reply": ...}`.
Mentions and replies to the bot always count as directed; so do greetings, questions,
conversation the bot was part of, and anything ambiguous — it only stays quiet when two
other people are clearly talking to each other.

## Local development

```sh
npm install
cp .env.example .env   # only DISCORD_TOKEN is needed
npm start
```

## Note on persistence

Railway's filesystem is ephemeral: the list of enabled channels (`data/`) resets on every
redeploy. Re-run `/enablechat` after deploys, or mount a Railway **Volume** on `/app/data`
and set `DATA_FILE=/app/data/enabled-channels.json` to persist it.
