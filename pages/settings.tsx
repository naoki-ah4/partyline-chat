import { render } from "crossbuck";
import { SettingsPage } from "../components/SettingsPage";
import { ChatLayout } from "../layouts/chat";

export const GET = () => render(SettingsPage, {}, { layout: ChatLayout });
