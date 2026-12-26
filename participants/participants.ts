import { and, eq, isNull, max, ne } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import * as v from "valibot";
import { Ulid } from "../db/ids";
import { isValidHandle, type Participant } from "../db/participants";
import * as schema from "../db/schema";
import { SYSTEM_ID } from "../db/system";
import { fail, ok } from "../result";

type Db = DrizzleSqliteDODatabase<typeof schema>;

const Handle = v.pipe(v.string(), v.toLowerCase(), v.check(isValidHandle));
const DisplayName = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64));
const Description = v.pipe(v.string(), v.maxLength(2000));
const AvatarUrl = v.pipe(v.string(), v.url(), v.startsWith("https://"), v.maxLength(2048));

export const CreateParticipantInput = v.object({
  handle: Handle,
  /** 省略すると handle と同じになる。 */
  displayName: v.optional(DisplayName),
  description: v.optional(Description),
});

export const UpdateParticipantInput = v.object({
  participantId: Ulid,
  handle: v.optional(Handle),
  role: v.optional(v.picklist(["admin", "member"])),
  disabled: v.optional(v.boolean()),
});

export const UpdateProfileInput = v.object({
  participantId: Ulid,
  displayName: v.optional(DisplayName),
  description: v.optional(v.nullable(Description)),
  avatarUrl: v.optional(v.nullable(AvatarUrl)),
});

const handleTaken = (db: Db, handle: string, exceptId = "") =>
  db
    .select()
    .from(schema.participants)
    .where(and(eq(schema.participants.handle, handle), ne(schema.participants.id, exceptId)))
    .get() !== undefined;

/**
 * 参加者の一覧。`system` は含めない。
 * メールアドレスとトークンの情報は、admin にだけ返す。
 */
export const listParticipants = (db: Db, actor: Participant) => {
  const rows = db
    .select({ participant: schema.participants, profile: schema.profiles })
    .from(schema.participants)
    .innerJoin(schema.profiles, eq(schema.profiles.participantId, schema.participants.id))
    .where(ne(schema.participants.id, SYSTEM_ID))
    .all();
  const tokens = actor.role === "admin" ? db.select().from(schema.tokens).all() : [];

  return ok({
    participants: rows.map(({ participant, profile }) => ({
      id: participant.id,
      kind: participant.kind,
      role: participant.role,
      handle: participant.handle,
      disabled: participant.disabledAt !== null,
      displayName: profile.displayName,
      description: profile.description,
      avatarUrl: profile.avatarUrl,
      ...(actor.role === "admin" && {
        email: participant.email,
        tokens: tokens
          .filter((token) => token.participantId === participant.id)
          .map((token) => ({ id: token.id, label: token.label, revoked: token.revokedAt !== null })),
      }),
    })),
  });
};

/** エージェントを作る。admin のみ。人間は初めてログインしたときに作られるので、ここでは作らない。 */
export const createParticipant = (
  db: Db,
  actor: Participant,
  { handle, displayName, description }: v.InferOutput<typeof CreateParticipantInput>,
  nextId: () => string,
) => {
  if (actor.role !== "admin") return fail("forbidden");

  return db.transaction((tx) => {
    if (handleTaken(tx, handle)) return fail("conflict");

    const participant = tx.insert(schema.participants).values({ id: nextId(), kind: "agent", handle }).returning().get();
    tx.insert(schema.profiles)
      .values({ participantId: participant.id, displayName: displayName ?? handle, description })
      .run();
    return ok({ participant });
  });
};

/**
 * 参加者の handle、権限、無効化を変える。admin のみ。
 * admin にできるのは人間だけ。有効な admin が1人もいなくなる変更は拒否する。
 */
export const updateParticipant = (
  db: Db,
  actor: Participant,
  { participantId, handle, role, disabled }: v.InferOutput<typeof UpdateParticipantInput>,
  now: number,
) => {
  if (actor.role !== "admin" || participantId === SYSTEM_ID) return fail("forbidden");

  return db.transaction((tx) => {
    const target = tx.select().from(schema.participants).where(eq(schema.participants.id, participantId)).get();
    if (!target) return fail("not_found");
    if (role === "admin" && target.kind !== "human") return fail("invalid");
    if (handle !== undefined && handleTaken(tx, handle, participantId)) return fail("conflict");

    const next = {
      handle: handle ?? target.handle,
      role: role ?? target.role,
      disabledAt: disabled === undefined ? target.disabledAt : disabled ? (target.disabledAt ?? now) : null,
    };
    const wasActiveAdmin = target.role === "admin" && target.disabledAt === null;
    if (wasActiveAdmin && (next.role !== "admin" || next.disabledAt !== null)) {
      const another = tx
        .select()
        .from(schema.participants)
        .where(and(eq(schema.participants.role, "admin"), isNull(schema.participants.disabledAt), ne(schema.participants.id, participantId)))
        .get();
      if (!another) return fail("conflict");
    }

    // 無効だった間の一括指令で、あとから起こさないようにする。
    if (target.disabledAt !== null && next.disabledAt === null) {
      const latest = tx.select({ id: max(schema.messages.id) }).from(schema.messages).get();
      tx.update(schema.roomMembers).set({ joinedAfterId: latest?.id }).where(eq(schema.roomMembers.participantId, participantId)).run();
    }

    const participant = tx.update(schema.participants).set(next).where(eq(schema.participants.id, participantId)).returning().get();
    return ok({ participant });
  });
};

/** プロフィールを変える。人間は自分の分だけ。エージェントの分は admin が変える。 */
export const updateProfile = (db: Db, actor: Participant, { participantId, ...changes }: v.InferOutput<typeof UpdateProfileInput>) =>
  db.transaction((tx) => {
    const target = tx.select().from(schema.participants).where(eq(schema.participants.id, participantId)).get();
    if (!target) return fail("not_found");

    const own = actor.kind === "human" && actor.id === participantId;
    const managed = actor.role === "admin" && target.kind === "agent";
    if (!own && !managed) return fail("forbidden");

    // 何も指定されていないと UPDATE が組めないので、同じ値を1つ入れておく。
    const profile = tx
      .update(schema.profiles)
      .set({ participantId, ...changes })
      .where(eq(schema.profiles.participantId, participantId))
      .returning()
      .get();
    return ok({ profile });
  });
