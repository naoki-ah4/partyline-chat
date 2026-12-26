import { and, eq, isNull } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import type { Credential } from "../auth/credential";
import * as schema from "./schema";

type Db = DrizzleSqliteDODatabase<typeof schema>;

export type Participant = typeof schema.participants.$inferSelect;

const HANDLE_MAX_LENGTH = 32;
const RESERVED_HANDLES = new Set(["all", "agents", "everyone", "here", "system"]);

/** handle として使える形か。小文字の英数字と - _ のみ、32文字まで、予約語は不可。 */
export const isValidHandle = (handle: string) =>
  /^[a-z0-9_-]+$/.test(handle) && handle.length <= HANDLE_MAX_LENGTH && !RESERVED_HANDLES.has(handle);

/** メールアドレスの @ より前から、まだ使われていない handle を作る。 */
const handleFromEmail = (db: Db, email: string) => {
  const local = email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, HANDLE_MAX_LENGTH);
  // 空になった、または予約語と同じになったときは、頭に user を付ける。
  const base = isValidHandle(local) ? local : ["user", local].filter(Boolean).join("-").slice(0, HANDLE_MAX_LENGTH);

  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : `-${n}`;
    const handle = base.slice(0, HANDLE_MAX_LENGTH - suffix.length) + suffix;
    const taken = db.select().from(schema.participants).where(eq(schema.participants.handle, handle)).get();
    if (!taken) return handle;
  }
};

const active = (participant: Participant | undefined) => (participant && participant.disabledAt === null ? participant : null);

const resolveAccess = (db: Db, { sub, email }: { sub: string; email: string }, nextId: () => string) =>
  db.transaction((tx) => {
    const bySub = tx.select().from(schema.participants).where(eq(schema.participants.accessSub, sub)).get();
    if (bySub) return active(bySub);

    // sub は、ユーザーの入れ直しや Zero Trust 組織の作り直しで変わる。email が同じなら同じ人として繋ぎ直す。
    const byEmail = tx.select().from(schema.participants).where(eq(schema.participants.email, email)).get();
    if (byEmail) {
      if (byEmail.disabledAt !== null) return null;
      return tx.update(schema.participants).set({ accessSub: sub }).where(eq(schema.participants.id, byEmail.id)).returning().get();
    }

    const hasHuman = tx.select().from(schema.participants).where(eq(schema.participants.kind, "human")).get();
    const handle = handleFromEmail(tx, email);
    const participant = tx
      .insert(schema.participants)
      .values({ id: nextId(), kind: "human", role: hasHuman ? "member" : "admin", handle, accessSub: sub, email })
      .returning()
      .get();
    tx.insert(schema.profiles).values({ participantId: participant.id, displayName: handle }).run();
    return participant;
  });

const resolveToken = (db: Db, hash: string) => {
  const row = db
    .select({ participant: schema.participants })
    .from(schema.tokens)
    .innerJoin(schema.participants, eq(schema.participants.id, schema.tokens.participantId))
    .where(and(eq(schema.tokens.tokenHash, hash), isNull(schema.tokens.revokedAt)))
    .get();
  // トークンで認証できるのはエージェントだけ。
  return row?.participant.kind === "agent" ? active(row.participant) : null;
};

/**
 * Credential から参加者を決める。認証できなければ null。
 * 人間は、初めてログインしたときに作る。最初の1人は admin になる。
 */
export const resolveParticipant = (db: Db, credential: Credential, nextId: () => string): Participant | null =>
  credential.kind === "access" ? resolveAccess(db, credential, nextId) : resolveToken(db, credential.hash);
