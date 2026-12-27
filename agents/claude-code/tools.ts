import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Partyline } from "./partyline";
import { formatEntry } from "./prompt";

const text = (value: string, isError = false) => ({ content: [{ type: "text" as const, text: value }], isError });

/** Claude に渡すツール。DM の内容が他へ漏れないように、読めるのは今いるルームだけにする。 */
export const createTools = (partyline: Pick<Partyline, "history" | "rooms" | "participants">, roomId: string) =>
  createSdkMcpServer({
    name: "partyline",
    version: "1.0.0",
    tools: [
      tool(
        "read_history",
        "Read earlier messages in this room, oldest first. Each entry is preceded by its message ID. To go further back, pass the first ID as `before`.",
        { before: z.string().optional().describe("Return messages older than this message ID. Omit for the latest."), limit: z.number().int().min(1).max(200).default(50) },
        async ({ before, limit }) => {
          const [result, participants] = await Promise.all([partyline.history(roomId, { before, limit }), partyline.participants()]);
          if (!result.ok) return text(`Could not read the history: ${result.error}`, true);
          const kinds = new Map(participants?.map(({ id, kind }) => [id, kind]));
          return text(result.messages.map((message) => `${message.id}\n${formatEntry(message, kinds.get(message.author.id) ?? "system")}`).join("\n") || "No messages.");
        },
        { annotations: { readOnlyHint: true } },
      ),
      tool(
        "list_members",
        "List who is in this room: @name, display name, whether human or agent, and what they do.",
        {},
        async () => {
          const [rooms, participants] = await Promise.all([partyline.rooms(), partyline.participants()]);
          const room = rooms?.find(({ id }) => id === roomId);
          if (!room || !participants) return text("Could not get the members.", true);
          const members = participants.filter(({ id, disabled }) => !disabled && room.members.includes(id));
          return text(members.map(({ handle, displayName, kind, description }) => `@${handle} (${displayName}, ${kind})${description ? `: ${description}` : ""}`).join("\n"));
        },
        { annotations: { readOnlyHint: true } },
      ),
    ],
  });
