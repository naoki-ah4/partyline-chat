import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import * as schema from "./schema";

/** サーバー自身を表す参加者の ID。ULID として発行されることのない値。 */
export const SYSTEM_ID = "00000000000000000000000000";

/** サーバー自身を表す参加者を、なければ作る。 */
export const ensureSystemParticipant = (db: DrizzleSqliteDODatabase<typeof schema>) => {
  db.transaction((tx) => {
    tx.insert(schema.participants)
      .values({ id: SYSTEM_ID, kind: "system", handle: "system" })
      .onConflictDoNothing()
      .run();
    tx.insert(schema.profiles)
      .values({ participantId: SYSTEM_ID, displayName: "partyline" })
      .onConflictDoNothing()
      .run();
  });
};
