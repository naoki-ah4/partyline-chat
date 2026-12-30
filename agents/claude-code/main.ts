import { homedir } from "node:os";
import { join } from "node:path";
import { createSessionOpener } from "./claude";
import { createAttachmentSaver } from "./files";
import { connectPartyline } from "./partyline";
import { createRooms } from "./rooms";
import { openStore } from "./store";
import { createTools } from "./tools";

const fail = (reason: string): never => {
  console.error(reason);
  process.exit(1);
};

const { PARTYLINE_URL, PARTYLINE_TOKEN, CLAUDE_CWD, CLAUDE_PATH, MAX_SESSIONS, STATE_DIRECTORY, ...env } = process.env;
const url = PARTYLINE_URL ?? fail("PARTYLINE_URL を設定してください。");
const token = PARTYLINE_TOKEN ?? fail("PARTYLINE_TOKEN を設定してください。");
const maxSessions = Number(MAX_SESSIONS ?? 8);
if (!Number.isInteger(maxSessions) || maxSessions < 1) fail("MAX_SESSIONS は1以上の整数にしてください。");

const stateDirectory = STATE_DIRECTORY ?? join(homedir(), ".local/state/partyline-claude-code");
const store = openStore(join(stateDirectory, "state.json"));

const partyline = connectPartyline({
  url,
  token,
  cursor: store.state.cursor,
  onStatus(status) {
    console.log(`接続: ${status}`);
    if (status === "signed_out") fail("認証できません。トークンが失効したか、参加者が無効にされています。");
    if (status === "online") void rooms.reportInterrupted();
  },
  onHello: (me) => void rooms.hello(me),
  onCaughtUp: (cursor) => rooms.caughtUp(cursor),
  onMessage: (message) => void rooms.receive(message),
  onRetracted: (messages) => void rooms.retract(messages),
});

const rooms = createRooms({
  partyline,
  store,
  // トークンは Claude Code に渡さない。渡す環境変数から除いてある。
  openSession: createSessionOpener({ cwd: CLAUDE_CWD ?? homedir(), executable: CLAUDE_PATH ?? join(homedir(), ".local/bin/claude"), env }),
  createTools: (roomId) => createTools(partyline, roomId),
  saveAttachments: createAttachmentSaver(join(stateDirectory, "files"), partyline.download),
  maxSessions,
  log: console.log,
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    partyline.stop();
    await rooms.close();
    process.exit(0);
  });
}

partyline.start();
