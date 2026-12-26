import { redirect, render, type Handler } from "crossbuck";
import { NoRoomPage } from "../components/NoRoomPage";
import { ChatLayout } from "../layouts/chat";
import type { HumanEnv } from "../routes/human";
import { getWorkspace } from "../workspace";

/** 参加しているルームがあれば、その最初のものを開く。 */
export const GET: Handler<HumanEnv> = async ({ c }) => {
  const result = await getWorkspace(c.env).listRooms(c.var.credential);
  const room = result.ok && result.rooms.find((candidate) => candidate.joined && !candidate.archived);
  return room ? redirect(`/rooms/${room.id}`) : render(NoRoomPage, {}, { layout: ChatLayout });
};
