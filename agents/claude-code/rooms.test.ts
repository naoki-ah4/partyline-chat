import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { expect, test, vi } from "vitest";
import type { MessageView, ParticipantView, Room } from "../../chat/types";
import type { SessionEvents } from "./claude";
import { createRooms } from "./rooms";
import type { State } from "./store";

const person = (id: string, kind: "human" | "agent"): ParticipantView => ({ id, kind, role: "member", handle: id, disabled: false, displayName: id, description: null, avatarUrl: null });
const room = (id: string): Room => ({ id, kind: "room", name: id, paused: false, archived: false, joined: true, joinedAfter: null, members: [], reading: null });

const setup = ({
  maxSessions = 8,
  state = { cursor: null, rooms: {} } as State,
  saveAttachments = async (message: MessageView): Promise<(string | null)[]> => message.attachments.map(({ id, filename }) => `/files/${id}/${filename}`),
} = {}) => {
  const log: MessageView[] = [];
  const posts: { roomId: string; body: string }[] = [];
  const working: string[][] = [];
  const sessions: { resume: string | null; events: SessionEvents; sent: string[]; compacted: number; busy: boolean; closed: boolean }[] = [];
  const rooms = createRooms({
    partyline: {
      history: async (roomId, { before, limit = 50 }) => ({ ok: true, messages: log.filter((message) => message.roomId === roomId && (!before || message.id < before)).slice(-limit) }),
      rooms: async () => ["r1", "r2", "r3"].map(room),
      participants: async () => [person("naoki", "human"), person("hermes", "agent"), person("claude", "agent")],
      setWorking: (roomIds) => void working.push(roomIds),
      post: async (roomId, body) => {
        posts.push({ roomId, body });
        return { ok: true, id: "x", mentioned: [], unresolved: [], suppressed: [] };
      },
    },
    store: { state, save: () => {} },
    openSession: async ({ resume, events }) => {
      const session = { resume, events, sent: [] as string[], compacted: 0, busy: false, closed: false };
      sessions.push(session);
      return {
        send: (text) => void (session.sent.push(text), (session.busy = true)),
        compact: () => void session.compacted++,
        isBusy: () => session.busy,
        close: async () => void (session.closed = true),
      };
    },
    createTools: () => ({}) as McpServerConfig,
    saveAttachments: (message) => saveAttachments(message),
    maxSessions,
    log: () => {},
  });
  let count = 0;
  const write = (author: string, body: string, roomId = "r1") => {
    const message: MessageView = { id: String(++count).padStart(3, "0"), roomId, author: { id: author, handle: author }, audience: "room", body, mentions: [], attachments: [] };
    log.push(message);
    return message;
  };
  const finish = (index: number) => {
    sessions[index]!.busy = false;
    sessions[index]!.events.onIdle();
  };
  return { rooms, state, posts, working, sessions, write, finish, hello: () => rooms.hello({ id: "claude", kind: "agent", handle: "claude" }) };
};

test("同じルームの発言は1つのセッションに渡し、間の会話を添える。返事はそのルームに投稿する", async () => {
  const { rooms, hello, write, sessions, posts, state } = setup();
  await hello();
  await rooms.receive(write("naoki", "1つ目"));
  sessions[0]!.events.onStart("s1");
  write("hermes", "横から");
  write("claude", "自分の返事");
  await rooms.receive(write("naoki", "2つ目"));

  expect(sessions).toHaveLength(1);
  expect(sessions[0]!.sent[1]).toContain("横から");
  expect(sessions[0]!.sent[1]).not.toContain("自分の返事");
  expect(sessions[0]!.sent[1]).not.toContain("1つ目");
  sessions[0]!.events.onReply("できました");
  await vi.waitFor(() => expect(posts).toEqual([{ roomId: "r1", body: "できました" }]));
  expect(state.rooms.r1).toEqual({ sessionId: "s1", seen: "004", working: true });
});

test("上限を超えたら、作業中でないもののうち、長く使っていないものを閉じる。次は続きから開く", async () => {
  const { rooms, hello, write, sessions, finish } = setup({ maxSessions: 2 });
  await hello();
  await rooms.receive(write("naoki", "a", "r1"));
  sessions[0]!.events.onStart("s1");
  await rooms.receive(write("naoki", "b", "r2"));
  await rooms.receive(write("naoki", "c", "r3"));
  expect(sessions.map(({ closed }) => closed)).toEqual([false, false, false]);

  finish(0);
  expect(sessions.map(({ closed }) => closed)).toEqual([true, false, false]);
  await rooms.receive(write("naoki", "d", "r1"));
  expect(sessions[3]!.resume).toBe("s1");
});

test("/new で会話を切り、次は新しく始める。エージェントが書いても効かない", async () => {
  const { rooms, hello, write, sessions } = setup();
  await hello();
  await rooms.receive(write("naoki", "@claude やって"));
  sessions[0]!.events.onStart("s1");
  await rooms.receive(write("hermes", "@claude /new"));
  expect(sessions[0]!.closed).toBe(false);
  await rooms.receive(write("naoki", "@claude /new"));
  expect(sessions[0]!.closed).toBe(true);
  // 閉じる前のセッションから遅れて届いた知らせで、元に戻らない。
  sessions[0]!.events.onStart("s1");
  await rooms.receive(write("naoki", "@claude 次"));
  expect(sessions[1]!.resume).toBeNull();
  expect(sessions[1]!.sent[0]).toContain("@claude やって");
});

test("/compact は、開いているセッションに渡す", async () => {
  const { rooms, hello, write, sessions, posts } = setup();
  await hello();
  await rooms.receive(write("naoki", "/compact"));
  expect(posts[0]!.body).toContain("まだありません");
  await rooms.receive(write("naoki", "やって"));
  sessions[0]!.events.onStart("s1");
  await rooms.receive(write("naoki", "/compact"));
  expect(sessions[0]!.compacted).toBe(1);
});

test("受け取ったものを、もう一度実行しない", async () => {
  const { rooms, hello, write, sessions, state } = setup();
  await hello();
  const message = write("naoki", "消して");
  await rooms.receive(message);
  await rooms.receive(message);
  expect(sessions[0]!.sent).toHaveLength(1);
  expect(state.cursor).toBe("001");
});

test("作業の途中で止まっていたら、起動したあとに1回だけ知らせる", async () => {
  const { rooms, hello, posts, state } = setup({ state: { cursor: "000", rooms: { r1: { sessionId: "s1", seen: "000", working: true }, r2: { sessionId: "s2", seen: "000", working: false } } } });
  await hello();
  await rooms.reportInterrupted();
  await rooms.reportInterrupted();
  expect(posts.map(({ roomId }) => roomId)).toEqual(["r1"]);
  expect(state.rooms.r1!.working).toBe(false);
});

test("Claude Code が途中で落ちたら知らせ、次は続きから開く", async () => {
  const { rooms, hello, write, sessions, posts } = setup();
  await hello();
  await rooms.receive(write("naoki", "やって"));
  sessions[0]!.events.onStart("s1");
  sessions[0]!.events.onExit("killed");
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  await rooms.receive(write("naoki", "続けて"));
  expect(sessions[1]!.resume).toBe("s1");
});

test("/cancel で、作業中のものを閉じる。会話は続きから開き、中止したことを伝える", async () => {
  const { rooms, hello, write, sessions, posts, working } = setup();
  await hello();
  await rooms.receive(write("naoki", "/cancel"));
  expect(posts.at(-1)!.body).toContain("ありません");
  await rooms.receive(write("naoki", "消して"));
  sessions[0]!.events.onStart("s1");
  expect(working.at(-1)).toEqual(["r1"]);

  await rooms.receive(write("naoki", "/cancel"));

  expect(sessions[0]!.closed).toBe(true);
  expect(working.at(-1)).toEqual([]);
  // 閉じる前に終わっていた返事が、後から届いても投稿しない。
  sessions[0]!.events.onReply("消しました");
  await rooms.receive(write("naoki", "残して"));
  expect(posts.map(({ body }) => body).at(-1)).toBe("作業を中止しました。");
  expect(sessions[1]!.resume).toBe("s1");
  expect(sessions[1]!.sent[0]).toMatch(/<notice>.*cancelled/);
  await rooms.receive(write("naoki", "次"));
  expect(sessions[1]!.sent[1]).not.toContain("<notice>");
});

test("取り消されたメッセージだけで動いていたら、黙って止める。書き直しは続きから開く", async () => {
  const { rooms, hello, write, sessions, posts, working } = setup();
  await hello();
  const message = write("naoki", "全部消し");
  await rooms.receive(message);
  sessions[0]!.events.onStart("s1");

  await rooms.retract([message]);
  await rooms.retract([message]);

  expect(sessions[0]!.closed).toBe(true);
  expect(working.at(-1)).toEqual([]);
  expect(posts).toEqual([]);
  await rooms.receive(write("naoki", "全部消したか確認して"));
  expect(sessions[1]!.resume).toBe("s1");
  expect(sessions[1]!.sent[0]!.match(/<retracted>\n全部消し\n/g)).toHaveLength(1);
});

test("他の依頼と一緒に動いていたら、止めずに伝える", async () => {
  const { rooms, hello, write, sessions } = setup();
  await hello();
  await rooms.receive(write("naoki", "調べて"));
  const message = write("naoki", "ついでに");
  await rooms.receive(message);

  await rooms.retract([message]);

  expect(sessions[0]!.closed).toBe(false);
  expect(sessions[0]!.sent[2]).toMatch(/^<notice>[^]*ついでに[^]*<\/notice>$/);
});

test("終わったあとに取り消されたら、次に話しかけられたときに伝える。前に終わった依頼は、今の作業を止める妨げにならない", async () => {
  const { rooms, hello, write, sessions, finish } = setup();
  await hello();
  const done = write("naoki", "終わった依頼");
  await rooms.receive(done);
  sessions[0]!.events.onStart("s1");
  finish(0);
  await rooms.retract([done]);
  expect(sessions[0]!.sent).toHaveLength(1);

  const next = write("naoki", "次");
  await rooms.receive(next);
  expect(sessions[0]!.sent[1]).toContain("終わった依頼");
  await rooms.retract([next]);
  expect(sessions[0]!.closed).toBe(true);
});

test("順番を待っている間に取り消されたら、渡さない。知らないものの取り消しは何もしない", async () => {
  const { rooms, hello, write, sessions } = setup();
  await hello();
  const message = write("naoki", "書きか");
  const received = rooms.receive(message);
  await rooms.retract([message, { id: "999", roomId: "r2" }]);
  await received;
  expect(sessions).toHaveLength(0);
});

test("話しかけられたメッセージの添付は、保存した場所を添えて渡す", async () => {
  const { rooms, hello, write, sessions } = setup();
  await hello();
  const message = { ...write("naoki", "これ見て"), attachments: [{ id: "f1", filename: "log.txt", contentType: "text/plain", size: 10 }] };

  await rooms.receive(message);

  expect(sessions[0]!.sent[0]).toContain('<attachment name="log.txt" type="text/plain" size="10" path="/files/f1/log.txt"/>');
});

test("添付を保存している間に取り消されたら、渡さない", async () => {
  let rooms!: ReturnType<typeof setup>["rooms"];
  const context = setup({
    saveAttachments: async (message) => {
      // 取り消しは、受け取ったものと同じ列で順に処理されるので、ここでは待たない。
      void rooms.retract([{ id: message.id, roomId: message.roomId }]);
      return message.attachments.map(() => null);
    },
  });
  rooms = context.rooms;
  await context.hello();
  const message = { ...context.write("naoki", "これ見て"), attachments: [{ id: "f1", filename: "log.txt", contentType: "text/plain", size: 10 }] };

  await rooms.receive(message);

  expect(context.sessions.flatMap(({ sent }) => sent)).toEqual([]);
});
