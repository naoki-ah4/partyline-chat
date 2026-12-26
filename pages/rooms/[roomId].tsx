import { render, type Handler } from "crossbuck";
import { RoomPage } from "../../components/RoomPage";
import { ChatLayout } from "../../layouts/chat";

export const GET: Handler = ({ params }) => render(RoomPage, { roomId: params.roomId! }, { layout: ChatLayout });
