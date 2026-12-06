import { SlashCommandBuilder, PermissionFlagsBits } from "discord.js";

export const commands = [
  new SlashCommandBuilder()
    .setName("enablechat")
    .setDescription(
      "Enable smart chat in this channel — I read messages and reply when someone is talking to me.",
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .setDMPermission(false),
  new SlashCommandBuilder()
    .setName("disablechat")
    .setDescription("Disable smart chat in this channel.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .setDMPermission(false),
  new SlashCommandBuilder()
    .setName("chatstatus")
    .setDescription("Check whether smart chat is enabled in this channel.")
    .setDMPermission(false),
];

export const commandJson = commands.map((c) => c.toJSON());
