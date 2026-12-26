import { decodeTime } from "ulid";

const clock = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit" });
const date = new Intl.DateTimeFormat("ja-JP", { month: "long", day: "numeric", weekday: "short" });
const dateWithYear = new Intl.DateTimeFormat("ja-JP", { dateStyle: "long" });

/** メッセージの時刻は、ID から取り出す。 */
export const sentAt = (messageId: string) => new Date(decodeTime(messageId));

export const formatClock = (time: Date) => clock.format(time);
export const formatDate = (time: Date, now = new Date()) =>
  (time.getFullYear() === now.getFullYear() ? date : dateWithYear).format(time);
export const isSameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
