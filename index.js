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

client.once(Events.ClientReady, async () => {
  console.log(`Logged in as ${client.user.tag}`);
  const ai = aiInfo();
  console.log(`AI brain: ${ai.model} @ ${ai.baseUrl} (${ai.style} API, key ${ai.key})`);
  if (!aiConfigured()) {
    console.warn("No AI key — smart chat will only respond to direct mentions/replies.");
  }
  try {
    const guildId = process.env.DISCORD_GUILD_ID || "";
    if (guildId) {
      const guild = await client.guilds.fetch(guildId);
      await guild.commands.set(commandJson);
      console.log(`Slash commands registered to guild ${guildId} (instant).`);
    } else {
      await client.application.commands.set(commandJson);
      console.log("Slash commands registered globally (may take a few minutes to appear).");
    }
  } catch (err) {
    console.error("Failed to register slash commands:", err.message);
  }
  console.log(
    `Invite: https://discord.com/oauth2/authorize?client_id=${client.user.id}&scope=bot%20applications.commands&permissions=84992`,
  );
});

// ---------------------------------------------------------------------------
// Slash commands: /enablechat /disablechat /chatstatus
// ---------------------------------------------------------------------------
client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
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
          `✅ Smart chat enabled in <#${interaction.channelId}>. I'll read messages here and reply when someone is talking to me.`,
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
      default:
        await interaction.reply({
          content: "Unknown command.",
          flags: MessageFlags.Ephemeral,
        });
    }
  } catch (err) {
    console.error("interaction error:", err);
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

    let decision;
    if (aiConfigured()) {
      await message.channel.sendTyping().catch(() => {});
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

    if (decision.directed && decision.reply) {
      for (const part of chunk(decision.reply)) {
        await message.reply({ content: part, allowedMentions: { parse: [], repliedUser: false } });
      }
    }
  } catch (err) {
    console.error("message handler error:", err);
  } finally {
    // small grace period keeps sendTyping from re-triggering instantly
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
