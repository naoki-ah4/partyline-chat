import { createApp } from "crossbuck";
import { Document, pages, root } from "./pages";

export { Workspace } from "./workspace";

export default createApp(pages, { root, document: Document });
