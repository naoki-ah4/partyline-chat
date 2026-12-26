import { eq } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import * as v from "valibot";
import { Ulid } from "../db/ids";
import type { Participant } from "../db/participants";
import * as schema from "../db/schema";
import { fail, ok } from "../result";

type Db = DrizzleSqliteDODatabase<typeof schema>;

export const IssueTokenInput = v.object({
  participantId: Ulid,
  /** どこで使うトークンかの覚え書き。 */
  label: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(64))),
});

export const RevokeTokenInput = v.object({ tokenId: Ulid });

/**
 * エージェントにトークンを発行する。admin のみ。
 * 保存するのはハッシュだけ。平文の `token` を返すのは、このときの1回だけ。
 */
export const issueToken = (
  db: Db,
  actor: Participant,
  { participantId, label }: v.InferOutput<typeof IssueTokenInput>,
  secret: { token: string; hash: string },
  nextId: () => string,
) => {
  if (actor.role !== "admin") return fail("forbidden");

  const target = db.select().from(schema.participants).where(eq(schema.participants.id, participantId)).get();
  if (!target) return fail("not_found");
  if (target.kind !== "agent") return fail("invalid");

  const id = nextId();
  db.insert(schema.tokens).values({ id, participantId, tokenHash: secret.hash, label }).run();
  return ok({ id, token: secret.token });
};

/** トークンを失効させる。admin のみ。 */
export const revokeToken = (db: Db, actor: Participant, { tokenId }: v.InferOutput<typeof RevokeTokenInput>, now: number) => {
  if (actor.role !== "admin") return fail("forbidden");

  const token = db.select().from(schema.tokens).where(eq(schema.tokens.id, tokenId)).get();
  if (!token) return fail("not_found");

  if (token.revokedAt === null) db.update(schema.tokens).set({ revokedAt: now }).where(eq(schema.tokens.id, tokenId)).run();
  return ok({});
};
