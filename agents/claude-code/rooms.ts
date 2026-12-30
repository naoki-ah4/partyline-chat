import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { BODY_MAX_LENGTH } from "../../messages/limits";
import type { Me, MessageView, ParticipantView, Room } from "../../chat/types";
import type { OpenSession, Session } from "./claude";
import type { Partyline } from "./partyline";
import { formatNotice, formatPrompt, instructions, parseControl, retraction, splitBody } from "./prompt";
import type { RoomState, Store } from "./store";

/** 前回から後の会話を、一緒に渡す件数の上限。 */
const EARLIER_LIMIT = 50;
/** 新しく始めるセッションに渡す、直近の会話の件数。 */
const FRESH_LIMIT = 20;

/** 取り消されたときに備えて覚えておく、渡したメッセージの件数。 */
const GIVEN_LIMIT = 20;

type Options = {
  partyline: Pick<Partyline, "history" | "rooms" | "participants" | "post" | "setWorking">;
  store: Store;
  openSession: OpenSession;
  createTools: (roomId: string) => McpServerConfig;
  /** 話しかけられたメッセージの添付を、この機械に保存する。保存した場所を、添付の順に返す。保存できなかったものは null。 */
  saveAttachments: (message: MessageView) => Promise<(string | null)[]>;
  /** 同時に開いておくセッションの数。 */
  maxSessions: number;
  log: (text: string) => void;
};

type Open = { session: Session; usedAt: number };

/** ルームごとに Claude Code を1つ持ち、届いたメッセージを渡して、返事を投稿する。 */
export const createRooms = ({ partyline, store, openSession, createTools, saveAttachments, maxSessions, log }: Options) => {
  const { state } = store;
  const open = new Map<string, Open>();
  /** 次に話しかけられたときに、Claude に伝えること。 */
  const notices = new Map<string, string[]>();
  /** ルームごとの、いまのセッションに渡したメッセージ。`active` は、その作業がまだ終わっていないもの。 */
  const given = new Map<string, { id: string; body: string; active: boolean }[]>();
  /** 取り消されたメッセージの ID。順番を待っている間に取り消されたものを、渡さないために使う。 */
  const retracted = new Set<string>();
  /** ルームごとに、受け取った順と返す順を守るための列。 */
  const incoming = new Map<string, Promise<void>>();
  const outgoing = new Map<string, Promise<void>>();
  // 前回、作業の途中で止まったルーム。
  const interrupted = Object.keys(state.rooms).filter((roomId) => state.rooms[roomId]!.working);
  for (const roomId of interrupted) state.rooms[roomId]!.working = false;
  let me: Me | null = null;
  let participants: ParticipantView[] = [];
  let rooms: Room[] = [];
  let clock = 0;

  const enqueue = (queue: Map<string, Promise<void>>, roomId: string, run: () => Promise<void>) => {
    const next = (queue.get(roomId) ?? Promise.resolve()).then(run).catch((error) => log(`${roomId}: ${error instanceof Error ? error.stack : error}`));
    queue.set(roomId, next);
    return next;
  };

  const roomState = (roomId: string) => (state.rooms[roomId] ??= { sessionId: null, seen: null, working: false });
  const update = (roomId: string, change: Partial<RoomState>) => {
    Object.assign(roomState(roomId), change);
    store.save();
    partyline.setWorking(Object.keys(state.rooms).filter((id) => state.rooms[id]!.working));
  };

  const settle = (roomId: string) => {
    for (const message of given.get(roomId) ?? []) message.active = false;
  };

  const notify = (roomId: string, notice: string) => notices.set(roomId, [...(notices.get(roomId) ?? []), notice]);

  const say = (roomId: string, text: string) =>
    enqueue(outgoing, roomId, async () => {
      for (const body of splitBody(text, BODY_MAX_LENGTH)) {
        const result = await partyline.post(roomId, body);
        if (!result.ok) {
          log(`${roomId}: 投稿できませんでした(${result.error})`);
          return;
        }
        if (result.suppressed.length > 0) {
          const names = result.suppressed.map(({ handle }) => `@${handle}`).join(", ");
          notify(roomId, `Your last message did not reach ${names}: calls between agents are paused or have hit their limit in this room.`);
        }
      }
    });

  /** 閉じている途中のセッション。終わる前に、同じ会話を開き直さないように。 */
  const closing = new Map<string, Promise<void>>();
  const close = async (roomId: string) => {
    const entry = open.get(roomId);
    open.delete(roomId);
    settle(roomId);
    if (entry) closing.set(roomId, entry.session.close());
    await closing.get(roomId);
  };

  /** 上限を超えた分を、長く使っていないものから閉じる。作業中のものは閉じない。会話は残り、次に話しかけられたら続きから開く。 */
  const trim = (keep?: string) => {
    const idle = [...open].filter(([roomId, { session }]) => roomId !== keep && !session.isBusy()).sort(([, a], [, b]) => a.usedAt - b.usedAt);
    for (const [roomId] of idle.slice(0, Math.max(0, open.size - maxSessions))) {
      log(`${roomId}: しばらく使っていないので閉じます`);
      void close(roomId);
    }
  };

  const ensureOpen = async (roomId: string): Promise<Open> => {
    const existing = open.get(roomId);
    if (existing) {
      existing.usedAt = ++clock;
      return existing;
    }
    await closing.get(roomId);
    // 閉じたあとに遅れて届いた知らせで、次のセッションの状態を変えないように、自分がまだ開いているかを確かめる。
    const current = (run: () => void) => () => {
      if (open.get(roomId) === entry) run();
    };
    const session = await openSession({
      resume: roomState(roomId).sessionId,
      instructions: instructions(me!.handle),
      tools: createTools(roomId),
      events: {
        onStart: (sessionId) => current(() => update(roomId, { sessionId }))(),
        onReply: (text) => current(() => void say(roomId, text))(),
        onFailure: (reason) => current(() => void say(roomId, `処理に失敗しました。\n\n> ${reason.slice(0, 500).replaceAll("\n", "\n> ")}`))(),
        onCompact: current(() => void say(roomId, "これまでの会話を要約して、コンテキストを圧縮しました。")),
        onIdle: current(() => {
          settle(roomId);
          update(roomId, { working: false });
          trim();
        }),
        onExit: (reason) =>
          current(() => {
            log(`${roomId}: Claude Code が終了しました: ${reason}`);
            open.delete(roomId);
            settle(roomId);
            const { working } = roomState(roomId);
            update(roomId, { working: false });
            if (working) void say(roomId, "Claude Code が途中で終了したため、作業が中断しました。続ける場合は、もう一度メッセージを送ってください。");
          })(),
      },
    });
    const entry: Open = { session, usedAt: ++clock };
    open.set(roomId, entry);
    trim(roomId);
    return entry;
  };

  const refresh = async () => {
    const [nextParticipants, nextRooms] = await Promise.all([partyline.participants(), partyline.rooms()]);
    participants = nextParticipants ?? participants;
    rooms = nextRooms ?? rooms;
  };

  const kindOf = (id: string) => participants.find((participant) => participant.id === id)?.kind ?? "system";

  /** 前に渡した分より後の会話。新しく始めるときは、直近の分だけ。 */
  const readEarlier = async (message: MessageView, fresh: boolean) => {
    const { seen } = roomState(message.roomId);
    const limit = fresh ? FRESH_LIMIT : EARLIER_LIMIT;
    const result = await partyline.history(message.roomId, { before: message.id, limit });
    if (!result.ok) return { earlier: [], truncated: true };
    const earlier = fresh ? result.messages : result.messages.filter(({ id, author }) => (seen === null || id > seen) && author.id !== me!.id);
    return { earlier, truncated: result.messages.length === limit && (fresh || seen === null || result.messages[0]!.id > seen) };
  };

  const handle = async (message: MessageView) => {
    const { roomId } = message;
    if (retracted.has(message.id)) return;
    const known = () => participants.some(({ id }) => id === message.author.id) && rooms.some(({ id }) => id === roomId);
    if (!known()) await refresh();

    const control = kindOf(message.author.id) === "human" ? parseControl(message.body, me!.handle) : null;
    if (control === "cancel") {
      if (!open.get(roomId)?.session.isBusy()) {
        await say(roomId, "進行中の作業はありません。");
        return;
      }
      // プロセスごと閉じて、裏の作業と、まだ手を付けていない依頼も止める。会話は残り、次に話しかけられたら続きから開く。
      await close(roomId);
      notify(roomId, "The work that was in progress, including background tasks and requests you had not started, was cancelled with /cancel. Do not resume it unless asked.");
      update(roomId, { seen: message.id, working: false });
      await say(roomId, "作業を中止しました。");
      return;
    }
    if (control === "new") {
      await close(roomId);
      notices.delete(roomId);
      given.delete(roomId);
      update(roomId, { sessionId: null, seen: message.id, working: false });
      await say(roomId, "新しいセッションを始めます。");
      return;
    }
    if (control === "compact") {
      if (roomState(roomId).sessionId === null) {
        await say(roomId, "圧縮する会話がまだありません。");
        return;
      }
      const { session } = await ensureOpen(roomId);
      update(roomId, { working: true });
      session.compact();
      return;
    }

    const room = rooms.find(({ id }) => id === roomId);
    const context = await readEarlier(message, roomState(roomId).sessionId === null);
    const files = await saveAttachments(message);
    const entry = await ensureOpen(roomId);
    // 履歴や添付を取っている間に、取り消されたかもしれない。
    if (retracted.has(message.id)) return;
    const prompt = formatPrompt(message, {
      ...context,
      files,
      room: room?.kind === "room" ? { kind: "room", name: room.name } : { kind: "dm" },
      notices: notices.get(roomId) ?? [],
      kindOf,
    });
    notices.delete(roomId);
    update(roomId, { seen: message.id, working: true });
    given.set(roomId, [...(given.get(roomId) ?? []), { id: message.id, body: message.body, active: true }].slice(-GIVEN_LIMIT));
    entry.session.send(prompt);
  };

  /** 渡したあとに取り消されたとき。その1件だけで動いているなら止め、他の依頼もあるなら伝えるだけにする。 */
  const takeBack = async (roomId: string, messageId: string) => {
    const messages = given.get(roomId) ?? [];
    const message = messages.find(({ id }) => id === messageId);
    if (!message) return;
    given.set(roomId, messages.filter((other) => other !== message));

    const session = open.get(roomId)?.session;
    if (message.active && session?.isBusy()) {
      if (messages.some((other) => other !== message && other.active)) {
        session.send(formatNotice(retraction(message.body)));
        return;
      }
      await close(roomId);
      update(roomId, { working: false });
    }
    if (roomState(roomId).sessionId !== null) notify(roomId, retraction(message.body));
  };

  return {
    /** 自分が誰かが分かったとき。繋ぎ直すたびに呼ぶ。 */
    async hello(participant: Me) {
      me = participant;
      await refresh();
    },
    /** 前回、作業の途中で止まったルームに知らせる。同じ依頼をもう一度実行すると二重になりうるので、続けるかは人に任せる。 */
    async reportInterrupted() {
      for (const roomId of interrupted.splice(0)) await say(roomId, "再起動したため、作業が中断しました。続ける場合は、もう一度メッセージを送ってください。");
    },
    receive(message: MessageView) {
      // 追いつきの途中で切れると、同じものがもう一度届く。
      if (state.cursor !== null && message.id <= state.cursor) return Promise.resolve();
      state.cursor = message.id;
      store.save();
      return enqueue(incoming, message.roomId, () => handle(message));
    },
    /** 取り消されたとき。同じものがもう一度届いてもよい。 */
    async retract(messages: { id: string; roomId: string }[]) {
      for (const { id } of messages) retracted.add(id);
      await Promise.all(messages.map(({ id, roomId }) => enqueue(incoming, roomId, () => takeBack(roomId, id))));
    },
    caughtUp(cursor: string) {
      if (state.cursor !== null && cursor <= state.cursor) return;
      state.cursor = cursor;
      store.save();
    },
    async close() {
      await Promise.all([...open.keys()].map(close));
    },
  };
};
