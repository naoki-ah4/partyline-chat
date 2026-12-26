import { and, asc, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import * as v from "valibot";
import { Ulid } from "../db/ids";
import type { Participant } from "../db/participants";
import * as schema from "../db/schema";
import { fail, ok } from "../result";
import { expandMentions, parseMentions } from "./mentions";

type Db = DrizzleSqliteDODatabase<typeof schema>;

const BODY_MAX_LENGTH = 20_000;
const HISTORY_DEFAULT_LIMIT = 50;
const HISTORY_MAX_LIMIT = 200;

export const PostInput = v.object({
  roomId: Ulid,
  body: v.pipe(v.string(), v.maxLength(BODY_MAX_LENGTH), v.regex(/\S/)),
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
 * 一括指令になるのは、人間が `@agents` と書いたときだけ。
 */
export const post = (db: Db, author: Participant, { roomId, body }: v.InferOutput<typeof PostInput>, nextId: () => string) =>
  db.transaction((tx) => {
    const room = tx.select().from(schema.rooms).where(eq(schema.rooms.id, roomId)).get();
    if (!room) return fail("not_found");

    const members = tx
      .select({ id: schema.participants.id, handle: schema.participants.handle })
      .from(schema.roomMembers)
      .innerJoin(schema.participants, eq(schema.participants.id, schema.roomMembers.participantId))
      .where(and(eq(schema.roomMembers.roomId, roomId), isNull(schema.participants.disabledAt)))
      .all();
    if (room.archivedAt !== null || !members.some((member) => member.id === author.id)) return fail("forbidden");

    const parsed = parseMentions(body, new Map(members.map((member) => [member.handle, member.id])));
    const id = nextId();
    tx.insert(schema.messages)
      .values({ id, roomId, authorId: author.id, audience: author.kind === "human" && parsed.broadcast ? "agents" : "room", body: parsed.body })
      .run();
    if (parsed.mentioned.length > 0) {
      tx.insert(schema.mentions)
        .values(parsed.mentioned.map((participantId) => ({ participantId, messageId: id })))
        .run();
    }

    const handles = new Map(members.map((member) => [member.id, member.handle]));
    return ok({
      id,
      mentioned: parsed.mentioned.map((participantId) => ({ id: participantId, handle: handles.get(participantId)! })),
      unresolved: parsed.unresolved,
      suppressed: [] as { id: string; handle: string }[],
    });
  });

/**
 * 参加しているルームのメッセージを、古い順に返す。
 * `after` があればその直後から、なければ新しい方から `limit` 件を取る。
 * 本文の `<@参加者ID>` は、今の handle に展開して返す。
 */
export const history = (db: Db, reader: Participant, { roomId, after, before, limit }: v.InferOutput<typeof HistoryInput>) => {
  const joined = db
    .select({ roomId: schema.roomMembers.roomId })
    .from(schema.roomMembers)
    .where(eq(schema.roomMembers.participantId, reader.id))
    .all()
    .map((row) => row.roomId);
  if (roomId && !joined.includes(roomId)) return fail("forbidden");

  const roomIds = roomId ? [roomId] : joined;
  if (roomIds.length === 0) return ok({ messages: [] });

  const rows = db
    .select()
    .from(schema.messages)
    .where(
      and(
        inArray(schema.messages.roomId, roomIds),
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

  const mentionsByMessage = Map.groupBy(
    db
      .select()
      .from(schema.mentions)
      .where(inArray(schema.mentions.messageId, rows.map((row) => row.id)))
      .all(),
    (mention) => mention.messageId,
  );

  return rows.map((row) => ({
    id: row.id,
    roomId: row.roomId,
    author: named(row.authorId),
    audience: row.audience,
    body: expandMentions(row.body, handles),
    mentions: (mentionsByMessage.get(row.id) ?? []).map((mention) => named(mention.participantId)),
  }));
};

export type MessageView = ReturnType<typeof toViews>[number];
