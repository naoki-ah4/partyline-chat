import { render } from "crossbuck";
import { ParticipantsPage } from "../components/ParticipantsPage";
import { ChatLayout } from "../layouts/chat";

export const GET = () => render(ParticipantsPage, {}, { layout: ChatLayout });
