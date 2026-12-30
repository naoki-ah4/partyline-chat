import { and, asc, desc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import * as v from "valibot";
import { attach, attachmentsOf, canAttach } from "../attachments/attachments";
import { Ulid } from "../db/ids";
import type { Participant } from "../db/participants";
import * as schema from "../db/schema";
import { readPausedAt } from "../db/settings";
import { fail, ok } from "../result";
import { refillRoom, spend } from "../rooms/budget";
import { isMember, joinedRoomIds } from "../rooms/membership";
import { pickResponder } from "./handoff";
import { ATTACHMENTS_PER_MESSAGE, BODY_MAX_LENGTH } from "./limits";
import { expandMentions, parseMentions } from "./mentions";

type Db = DrizzleSqliteDODatabase<typeof schema>;

// SQLite に1回で渡せるパラメータは100個まで。mentions は1行で2個使う。
const MENTIONS_PER_INSERT = 50;
const HISTORY_DEFAULT_LIMIT = 50;
const HISTORY_MAX_LIMIT = 200;

export const PostInput = v.object({
  roomId: Ulid,
  /** 空でもよいのは、添付があるときだけ。 */
  body: v.pipe(v.string(), v.maxLength(BODY_MAX_LENGTH)),
  /** 先にアップロードしておいた添付。自分が上げて、まだ投稿していないものだけ。 */
  attachmentIds: v.optional(v.pipe(v.array(Ulid), v.maxLength(ATTACHMENTS_PER_MESSAGE), v.check((ids) => new Set(ids).size === ids.length))),
});

export const HistoryInput = v.object({
  /** 省略すると、参加しているすべてのルームが対象になる。 */
  roomId: v.optional(Ulid),
  /** この ID より後を、古い順に取る。 */
  after: v.optional(Ulid),
  /** この ID より前を取る。 */
  before: v.optional(Ulid),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(HISTORY_MAX_LIMIT)), HISTORY_DEFAULT_LIMIT),
});

/**
 * メッセージを投稿する。本文のメンションは、ここで `<@参加者ID>` に置き換えて保存する。
 * 一括指令になるのは、人間が `@agents` と書いたときだけ。dm では、人間が書けばいつも相手のエージェントに届くので、一括指令にはしない。
 * ルームで人間が `@` を1つも書かなかったときは、エージェントを1人選んで届ける。選び方は `pickResponder` に書いた。
 * 該当しない `@名前` だけを書いたときは選ばない。誰かを呼んだつもりなので、届かなかったと伝えるだけにする。
 * エージェントが他のエージェントに届けられるのは、停止中でなく、予算が足りる分だけ。人間の発言は予算を戻す。
 */
export const post = (db: Db, author: Participant, { roomId, body, attachmentIds = [] }: v.InferOutput<typeof PostInput>, nextId: () => string, now: number) =>
  db.transaction((tx) => {
    if (!/\S/.test(body) && attachmentIds.length === 0) return fail("invalid");
    const room = tx.select().from(schema.rooms).where(eq(schema.rooms.id, roomId)).get();
    if (!room) return fail("not_found");

    const members = tx
      .select({ id: schema.participants.id, handle: schema.participants.handle, kind: schema.participants.kind })
      .from(schema.roomMembers)
      .innerJoin(schema.participants, eq(schema.participants.id, schema.roomMembers.participantId))
      .where(and(eq(schema.roomMembers.roomId, roomId), isNull(schema.participants.disabledAt)))
      .all();
    if (room.archivedAt !== null || !members.some((member) => member.id === author.id)) return fail("forbidden");
    // 予算を使う前に確かめる。失敗を返しても、それまでに書いたものは戻らない。
    if (!canAttach(tx, author, attachmentIds)) return fail("invalid");

    const parsed = parseMentions(body, new Map(members.map((member) => [member.handle, member.id])));
    const byId = new Map(members.map((member) => [member.id, member]));

    let suppressed: string[] = [];
    if (author.kind === "human") {
      refillRoom(tx, roomId);
    } else {
      // 予算が要るのは、他のエージェントを起こすときだけ。足りなければ、本文に先に現れた相手から届ける。
      const wakes = parsed.mentioned.filter((participantId) => participantId !== author.id && byId.get(participantId)!.kind === "agent");
      const paused = room.pausedAt !== null || readPausedAt(tx) !== null;
      suppressed = wakes.slice(paused ? 0 : spend(tx, roomId, author.id, wakes.length, now));
    }
    const agents = members.filter(({ kind }) => kind === "agent").map(({ id }) => id);
    const broadcast = room.kind === "room" && author.kind === "human" && parsed.broadcast;
    // 人間の発言に、サーバーが届け先を足す。DM では相手のエージェント、ルームでは宛先がないときに選んだ1人。
    const implicit: string[] = [];
    if (author.kind === "human" && room.kind === "dm") implicit.push(...agents);
    if (author.kind === "human" && room.kind === "room" && !broadcast && parsed.mentioned.length === 0 && parsed.unresolved.length === 0) {
      const responder = pickResponder(tx, roomId, agents, now, Math.random);
      if (responder) implicit.push(responder);
    }
    const mentioned = [...new Set([...parsed.mentioned, ...implicit])].filter((participantId) => !suppressed.includes(participantId));

    const id = nextId();
    tx.insert(schema.messages)
      .values({ id, roomId, authorId: author.id, audience: broadcast ? "agents" : "room", body: parsed.body })
      .run();
    for (let start = 0; start < mentioned.length; start += MENTIONS_PER_INSERT) {
      tx.insert(schema.mentions)
        .values(mentioned.slice(start, start + MENTIONS_PER_INSERT).map((participantId) => ({ participantId, messageId: id })))
        .run();
    }
    attach(tx, id, attachmentIds);

    const named = (participantId: string) => ({ id: participantId, handle: byId.get(participantId)!.handle });
    return ok({
      id,
      // エージェントには自分が書いたものを届けないので、自分へのメンションは「届いた宛先」に含めない。
      mentioned: mentioned.filter((participantId) => author.kind === "human" || participantId !== author.id).map(named),
      unresolved: parsed.unresolved,
      suppressed: suppressed.map(named),
    });
  });

/**
 * 参加しているルームのメッセージを、古い順に返す。
 * `after` があればその直後から、なければ新しい方から `limit` 件を取る。
 * 本文の `<@参加者ID>` は、今の handle に展開して返す。
 */
export const history = (db: Db, reader: Participant, { roomId, after, before, limit }: v.InferOutput<typeof HistoryInput>) => {
  if (roomId && !isMember(db, roomId, reader.id)) return fail("forbidden");

  const rows = db
    .select()
    .from(schema.messages)
    .where(
      and(
        isNull(schema.messages.retractedAt),
        roomId ? eq(schema.messages.roomId, roomId) : inArray(schema.messages.roomId, joinedRoomIds(db, reader.id)),
        after ? gt(schema.messages.id, after) : undefined,
        before ? lt(schema.messages.id, before) : undefined,
      ),
    )
    .orderBy(after ? asc(schema.messages.id) : desc(schema.messages.id))
    .limit(limit)
    .all();
  if (!after) rows.reverse();
  return ok({ messages: toViews(db, rows) });
};

type Message = typeof schema.messages.$inferSelect;

/** 保存されたメッセージを、読み手に返す形にする。本文の `<@参加者ID>` は今の handle に展開し、書き手と宛先を付ける。 */
export const toViews = (db: Db, rows: Message[]) => {
  if (rows.length === 0) return [];

  const handles = new Map(
    db
      .select({ id: schema.participants.id, handle: schema.participants.handle })
      .from(schema.participants)
      .all()
      .map(({ id, handle }) => [id, handle]),
  );
  const named = (id: string) => ({ id, handle: handles.get(id)! });

  // ID は1つの JSON にまとめて渡す。1つずつ渡すと、パラメータの上限(100個)を超える。
  const ids = JSON.stringify(rows.map((row) => row.id));
  const mentionsByMessage = Map.groupBy(
    db
      .select()
      .from(schema.mentions)
      .where(inArray(schema.mentions.messageId, sql`(SELECT value FROM json_each(${ids}))`))
      .all(),
    (mention) => mention.messageId,
  );

  const attachmentsByMessage = attachmentsOf(db, rows.map((row) => row.id));

  return rows.map((row) => ({
    id: row.id,
    roomId: row.roomId,
    author: named(row.authorId),
    audience: row.audience,
    body: expandMentions(row.body, handles),
    mentions: (mentionsByMessage.get(row.id) ?? []).map((mention) => named(mention.participantId)),
    attachments: attachmentsByMessage.get(row.id) ?? [],
  }));
};

export type MessageView = ReturnType<typeof toViews>[number];
