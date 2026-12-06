import http from "node:http";
import {
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  PermissionFlagsBits,
} from "discord.js";
import {
  aiConfigured,
  aiInfo,
  botName,
  decideAndReply,
  fallbackDecision,
} from "./src/ai.js";
import { commandJson } from "./src/commands.js";
import * as store from "./src/store.js";

// Load .env for local development (Railway provides real env vars).
try {
  if (typeof process.loadEnvFile === "function") process.loadEnvFile(".env");
} catch {
  /* no .env file — fine */
}

const TOKEN = process.env.DISCORD_TOKEN || "";
if (!TOKEN) {
  console.error("Missing DISCORD_TOKEN. Set it in Railway Variables (or a local .env file).");
  process.exit(1);
}

const COOLDOWN_MS = Number(process.env.CHAT_COOLDOWN_MS) || 2000;

// ---------------------------------------------------------------------------
// Tiny HTTP server so Railway has a health check / web endpoint.
// ---------------------------------------------------------------------------
const port = Number(process.env.PORT) || 3000;
http
  .createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`weirdlybot ok — smart chat enabled in ${store.count()} channel(s)\n`);
  })
  .listen(port, "0.0.0.0", () => console.log(`health server listening on :${port}`));

// ---------------------------------------------------------------------------
// Discord client
// Message Content intent is REQUIRED (enable it in the Discord developer
// portal → Bot → Privileged Gateway Intents) or the bot cannot read messages.
// ---------------------------------------------------------------------------
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

// ---------------------------------------------------------------------------
// Slash command registration — registered globally AND per server (per-server
// is instant; global can take up to an hour to show up). Retried until it
// works so the commands always end up live.
// ---------------------------------------------------------------------------
let registrationSucceeded = false;

async function registerAllCommands(reason = "boot") {
  const results = [];
  try {
    await client.application.commands.set(commandJson);
    registrationSucceeded = true;
    results.push("global ✓");
  } catch (err) {
    results.push(`global ✗ (${err.message})`);
  }

  const targets = new Map(client.guilds.cache.map((g) => [g.id, g]));
  const explicit = process.env.DISCORD_GUILD_ID || "";
  if (explicit && !targets.has(explicit)) {
    try {
      targets.set(explicit, await client.guilds.fetch(explicit));
    } catch (err) {
      results.push(`guild ${explicit} ✗ (${err.message})`);
    }
  }
  for (const guild of targets.values()) {
    try {
      await guild.commands.set(commandJson);
      registrationSucceeded = true;
      results.push(`${guild.name} ✓`);
    } catch (err) {
      results.push(`${guild.name} ✗ (${err.message})`);
    }
  }
  console.log(`Slash commands [${reason}]: ${results.join(", ")}`);
}

client.once(Events.ClientReady, async () => {
  console.log(`Logged in as ${client.user.tag}`);
  const ai = aiInfo();
  console.log(`AI brain: ${ai.model} @ ${ai.baseUrl} (${ai.style} API, key ${ai.key})`);
  if (!aiConfigured()) {
    console.warn("No AI key — smart chat will only respond to direct mentions/replies.");
  }
  await registerAllCommands("boot");
  // If registration failed (e.g. Discord hiccup), keep trying.
  setInterval(() => {
    if (!registrationSucceeded) registerAllCommands("retry");
  }, 60_000);
  console.log(
    `Invite: https://discord.com/oauth2/authorize?client_id=${client.user.id}&scope=bot%20applications.commands&permissions=84992`,
  );
});

// The moment the bot joins a server, register commands there — instant availability.
client.on(Events.GuildCreate, (guild) => {
  if (!client.isReady()) return; // startup cache sync — the ready handler covers it
  registerAllCommands(`joined ${guild.name}`);
});

// ---------------------------------------------------------------------------
// Slash commands: /enablechat /disablechat /chatstatus
// ---------------------------------------------------------------------------
client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  console.log(`Interaction: /${interaction.commandName} from ${interaction.user?.username}`);
  try {
    switch (interaction.commandName) {
      case "enablechat": {
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) {
          await interaction.reply({
            content: "You need the **Manage Channels** permission to do that.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        store.enable(interaction.channelId);
        await interaction.reply(
          `✅ Smart chat enabled in <#${interaction.channelId}>.\n` +
            `Mention me, reply to me, say hi, or ask something — I read the context and answer when a message seems directed at me. Chatter between other people I leave alone.`,
        );
        break;
      }
      case "disablechat": {
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) {
          await interaction.reply({
            content: "You need the **Manage Channels** permission to do that.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        store.disable(interaction.channelId);
        await interaction.reply(`🛑 Smart chat disabled in <#${interaction.channelId}>.`);
        break;
      }
      case "chatstatus": {
        await interaction.reply({
          content: store.isEnabled(interaction.channelId)
            ? `🟢 Smart chat is **enabled** in <#${interaction.channelId}>.`
            : `🔴 Smart chat is **disabled** here. Use \`/enablechat\` to turn it on.`,
          flags: MessageFlags.Ephemeral,
        });
        break;
      }
      default: {
        await interaction.reply({
          content:
            `I don't know the command \`/${interaction.commandName}\` — it's probably left over from an old version of me. ` +
            `My commands are: \`/enablechat\`, \`/disablechat\`, \`/chatstatus\`.`,
          flags: MessageFlags.Ephemeral,
        });
      }
    }
  } catch (err) {
    console.error(`interaction error (/${interaction.commandName}):`, err);
    await interaction
      .reply({ content: "Something went wrong running that command.", flags: MessageFlags.Ephemeral })
      .catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// Smart chat: read messages in enabled channels, decide if the bot is being
// talked to (using recent context), and reply when it is.
// ---------------------------------------------------------------------------
const busy = new Set();
const lastCall = new Map(); // channelId -> timestamp

function clean(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

function chunk(text, max = 2000) {
  const out = [];
  let rest = String(text).trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max * 0.5) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

async function buildTranscript(message, meId) {
  try {
    const fetched = await message.channel.messages.fetch({ limit: 12 });
    return [...fetched.values()]
      .reverse()
      .map((m) => {
        const who = m.author.id === meId ? `${botName()} (assistant)` : m.author.username;
        const body =
          clean(m.content) ||
          (m.attachments.size ? "[attachment]" : m.embeds.length ? "[embed]" : "[empty]");
        return `${who}: ${body}`;
      })
      .join("\n");
  } catch {
    return `${message.author.username}: ${clean(message.content)}`;
  }
}

client.on(Events.MessageCreate, async (message) => {
  try {
    if (message.author.bot || message.webhookId || !message.guild) return;
    if (!store.isEnabled(message.channelId)) return;
    if (!message.content && !message.attachments.size && !message.embeds.length) return;

    const now = Date.now();
    if (busy.has(message.channelId)) return;
    if (now - (lastCall.get(message.channelId) || 0) < COOLDOWN_MS) return;
    busy.add(message.channelId);
    lastCall.set(message.channelId, now);

    // Direct triggers: @mention or a reply to one of the bot's messages.
    const ref = message.reference
      ? await message.fetchReference().catch(() => null)
      : null;
    const forced =
      message.mentions.has(client.user) || Boolean(ref && ref.author.id === client.user.id);

    let typingTimer = null;
    try {
      let decision;
      if (aiConfigured()) {
        // Only show typing when a reply is guaranteed (mention/reply) — otherwise
        // the indicator lies when the decision turns out to be "not directed".
        if (forced) {
          await message.channel.sendTyping().catch(() => {});
          typingTimer = setInterval(() => message.channel.sendTyping().catch(() => {}), 8000);
        }
        const transcript = await buildTranscript(message, client.user.id);
        try {
          decision = await decideAndReply({
            transcript,
            userName: message.author.username,
            latestText: clean(message.content) || "[attachment/embed only]",
            forced,
          });
        } catch (err) {
          console.error("AI call failed:", err.message);
          decision = fallbackDecision({ forced, latestText: message.content });
        }
      } else {
        decision = fallbackDecision({ forced, latestText: message.content });
      }

      if (decision.directed) {
        const reply =
          decision.reply ||
          "I'm here — not sure what to say to that one, but say it again or ask me something?";
        for (const part of chunk(reply)) {
          await message.reply({ content: part, allowedMentions: { parse: [], repliedUser: false } });
        }
      }
    } finally {
      if (typingTimer) clearInterval(typingTimer);
    }
  } catch (err) {
    console.error("message handler error:", err);
  } finally {
    setTimeout(() => busy.delete(message.channelId), 1000);
  }
});

process.on("unhandledRejection", (err) => console.error("unhandled rejection:", err));
process.on("uncaughtException", (err) => console.error("uncaught exception:", err));

function shutdown() {
  console.log("Shutting down…");
  try {
    client.destroy();
  } catch {
    /* ignore */
  }
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

client.login(TOKEN).catch((err) => {
  console.error("Login failed (check DISCORD_TOKEN):", err.message);
  process.exit(1);
});
