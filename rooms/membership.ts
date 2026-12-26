import { and, eq } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import * as schema from "../db/schema";

type Db = DrizzleSqliteDODatabase<typeof schema>;

export const isMember = (db: Db, roomId: string, participantId: string) =>
  db
    .select()
    .from(schema.roomMembers)
    .where(and(eq(schema.roomMembers.roomId, roomId), eq(schema.roomMembers.participantId, participantId)))
    .get() !== undefined;

/** 参加しているルームの ID を選ぶサブクエリ。`inArray` に渡して使う。 */
export const joinedRoomIds = (db: Db, participantId: string) =>
  db.select({ roomId: schema.roomMembers.roomId }).from(schema.roomMembers).where(eq(schema.roomMembers.participantId, participantId));
