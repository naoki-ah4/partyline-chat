import { redirect, render, type Handler } from "crossbuck";
import { NoRoomPage } from "../components/NoRoomPage";
import { ChatLayout } from "../layouts/chat";
import type { HumanEnv } from "../routes/human";
import { getWorkspace } from "../workspace";

/** 参加しているルームがあれば、その最初のものを開く。なければ DM を開く。 */
export const GET: Handler<HumanEnv> = async ({ c }) => {
  const result = await getWorkspace(c.env).listRooms(c.var.credential);
  const joined = result.ok ? result.rooms.filter((room) => room.joined && !room.archived) : [];
  const room = joined.find(({ kind }) => kind === "room") ?? joined[0];
  return room ? redirect(`/rooms/${room.id}`) : render(NoRoomPage, {}, { layout: ChatLayout });
};
