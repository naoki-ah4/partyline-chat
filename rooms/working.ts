import { and, eq, isNull } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import * as v from "valibot";
import { Ulid } from "../db/ids";
import * as schema from "../db/schema";

type Db = DrizzleSqliteDODatabase<typeof schema>;

export const WorkingInput = v.object({
  /** いま作業しているルームのすべて。ここにないルームでは、作業していないことになる。 */
  roomIds: v.pipe(v.array(Ulid), v.maxLength(100)),
});

/** ルームにいる人間の ID。作業中かどうかは、エージェントには知らせない。 */
export const humansIn = (db: Db, roomId: string) =>
  db
    .select({ id: schema.participants.id })
    .from(schema.roomMembers)
    .innerJoin(schema.participants, eq(schema.participants.id, schema.roomMembers.participantId))
    .where(and(eq(schema.roomMembers.roomId, roomId), eq(schema.participants.kind, "human"), isNull(schema.participants.disabledAt)))
    .all()
    .map(({ id }) => id);
