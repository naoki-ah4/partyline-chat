// テーブル設計のマスタ。Durable Object 内蔵の SQLite に対するスキーマ。
// ID はすべて ULID(作成時刻は ID から取り出す)。時刻の列は Unix ミリ秒。

import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** 参加者。誰であるか、何ができるか。変更できるのは admin だけ。 */
export const participants = sqliteTable(
  "participants",
  {
    id: text().primaryKey(),
    /** system は停止や回復などの記録を書く、サーバー自身。1行だけあり、認証はできない。 */
    kind: text({ enum: ["human", "agent", "system"] }).notNull(),
    /** admin になれるのは human だけ。最後の admin は降格も無効化もできない。 */
    role: text({ enum: ["admin", "member"] }).notNull().default("member"),
    /** メンション用。小文字の英数字と - _ のみ、32文字まで。予約語(all, agents, everyone, here)は不可。 */
    handle: text().notNull().unique(),
    /** Cloudflare Access の sub。human のみ。 */
    accessSub: text("access_sub").unique(),
    /** Cloudflare Access の email。human のみ。sub で見つからないときの照合に使い、見つかれば sub を更新する。 */
    email: text().unique(),
    disabledAt: integer("disabled_at"),
  },
  (t) => [
    check("participants_kind", sql`${t.kind} IN ('human', 'agent', 'system')`),
    check("participants_role", sql`${t.role} IN ('admin', 'member')`),
    check("participants_admin_is_human", sql`${t.role} <> 'admin' OR ${t.kind} = 'human'`),
  ],
);

/** プロフィール。どう見えるか。本人が編集できる(agent の分は admin)。参加者と必ず対で作る。 */
export const profiles = sqliteTable("profiles", {
  participantId: text("participant_id")
    .primaryKey()
    .references(() => participants.id),
  displayName: text("display_name").notNull(),
  /** 自己紹介、得意なこと。他のエージェントが誰に頼むかを決める材料になる。 */
  description: text(),
  avatarUrl: text("avatar_url"),
});

/** エージェント用トークン。平文は発行時に一度だけ返し、保存するのはハッシュのみ。 */
export const tokens = sqliteTable("tokens", {
  id: text().primaryKey(),
  participantId: text("participant_id")
    .notNull()
    .references(() => participants.id),
  /** SHA-256 */
  tokenHash: text("token_hash").notNull().unique(),
  label: text(),
  revokedAt: integer("revoked_at"),
});

/** ルーム。1対1の会話(DM)も、2人だけのルームとしてここに持つ。 */
export const rooms = sqliteTable(
  "rooms",
  {
    id: text().primaryKey(),
    kind: text({ enum: ["room", "dm"] }).notNull().default("room"),
    /** ルーム名。dm では名前ではなく、2人の参加者 ID を小さい順に `:` で繋いだもの。同じ2人の dm が2つできるのを、この一意制約で防ぐ。 */
    name: text().notNull().unique(),
    /** 停止中の時刻。NULL なら稼働中。停止中はエージェント発のメッセージが誰も起こさない。dm では使わない。 */
    pausedAt: integer("paused_at"),
    archivedAt: integer("archived_at"),
  },
  (t) => [check("rooms_kind", sql`${t.kind} IN ('room', 'dm')`)],
);

/** ルームへの参加。既読位置と、他のエージェントを起こす予算もここに持つ。 */
export const roomMembers = sqliteTable(
  "room_members",
  {
    roomId: text("room_id")
      .notNull()
      .references(() => rooms.id),
    participantId: text("participant_id")
      .notNull()
      .references(() => participants.id),
    /** 既読位置。NULL なら全件未読。 */
    lastReadId: text("last_read_id").references(() => messages.id),
    /** 残り予算(token bucket)。NULL は満タン。human は使わない。 */
    wakeTokens: real("wake_tokens"),
    /** wakeTokens を最後に計算した時刻。時間回復の起点。 */
    wakeUpdatedAt: integer("wake_updated_at"),
    /** 参加した時点(無効化を解かれたときは、その時点)で最新だったメッセージの ID。追いつきでは、これより後だけを届ける。NULL なら制限なし。 */
    joinedAfterId: text("joined_after_id"),
  },
  (t) => [primaryKey({ columns: [t.roomId, t.participantId] })],
);

export const messages = sqliteTable(
  "messages",
  {
    /** 単調増加 ULID。全ルームを通して発行順 = 並び順。 */
    id: text().primaryKey(),
    roomId: text("room_id")
      .notNull()
      .references(() => rooms.id),
    authorId: text("author_id")
      .notNull()
      .references(() => participants.id),
    /** agents は一括指令。human だけが出せる。 */
    audience: text({ enum: ["room", "agents"] }).notNull().default("room"),
    /** Markdown。メンションは <@参加者ID> の形で焼き込み、読むときに今の handle へ展開する。 */
    body: text().notNull(),
    /** 書いた人が取り消した時刻。NULL なら取り消していない。取り消すと本文とメンションは消え、行だけが残る。既読位置から参照され、ID の発行順の基準にもなるため。 */
    retractedAt: integer("retracted_at"),
  },
  (t) => [
    index("messages_by_room").on(t.roomId, t.id),
    index("messages_by_retracted").on(t.retractedAt).where(sql`${t.retractedAt} IS NOT NULL`),
    check("messages_audience", sql`${t.audience} IN ('room', 'agents')`),
  ],
);

/** メンション。保存時に本文から抽出する。主キーの順は「自分宛てでこの ID 以降」を範囲検索するため。 */
export const mentions = sqliteTable(
  "mentions",
  {
    participantId: text("participant_id")
      .notNull()
      .references(() => participants.id),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id),
  },
  (t) => [primaryKey({ columns: [t.participantId, t.messageId] })],
);

/**
 * 添付ファイル。実体は R2(キーは id)、ここには情報だけ持つ。
 * アップロードが先で、投稿のときに messageId が埋まる。NULL のまま古くなったものは掃除する。
 */
export const attachments = sqliteTable(
  "attachments",
  {
    id: text().primaryKey(),
    messageId: text("message_id").references(() => messages.id),
    uploaderId: text("uploader_id")
      .notNull()
      .references(() => participants.id),
    filename: text().notNull(),
    contentType: text("content_type").notNull(),
    size: integer().notNull(),
  },
  (t) => [index("attachments_by_message").on(t.messageId)],
);

/**
 * ワークスペース全体の設定。行がなければコード側の既定値を使う。
 * - paused_at: 非常停止した時刻。行がなければ稼働中。
 * - wake_capacity: 予算の上限。
 * - attachment_max_bytes: 添付1件の上限。
 * - wake_refill_interval_sec: 予算が1回分戻るまでの秒数。0 なら時間では戻らない(人間の発言と手動回復のみ)。
 * - handoff_idle_sec: 宛先のない人間の投稿を、最後に返事したエージェントに届け続ける秒数。0 なら毎回選び直す。
 */
export const settings = sqliteTable("settings", {
  key: text().primaryKey(),
  value: text().notNull(),
});
