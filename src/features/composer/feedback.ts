import { compareDecimalIds } from "../../core/ids";

export type LocalSend = Readonly<{
  id: number;
  roomId: string;
  text: string;
  baseline: string | null;
  status: "posting" | "submitted" | "unknown" | "rejected";
}>;

type ObservedThread = Readonly<{
  order: readonly string[];
  messages: Readonly<
    Record<string, Readonly<{ id: string; fromMe: boolean; text: string }>>
  >;
}>;

/** An observed row is not a delivery receipt. Never guess among repeated texts,
 * old rows, or an empty baseline. Keep ambiguous/failed attempts visible. */
export function matchingRows(
  attempt: LocalSend,
  thread: ObservedThread,
): readonly string[] {
  const baseline = attempt.baseline;
  if (baseline === null) return [];
  return thread.order.filter((id) => {
    const row = thread.messages[id];
    return (
      row?.fromMe === true &&
      row.text === attempt.text &&
      compareDecimalIds(id, baseline) > 0
    );
  });
}

export function reconcileLocalSends(
  pending: readonly LocalSend[],
  roomId: string,
  thread: ObservedThread,
): readonly LocalSend[] {
  const active = pending.filter((item) => item.roomId === roomId);
  const next = pending.filter((item) => {
    if (item.roomId !== roomId || item.status !== "submitted") return true;
    if (active.some((other) => other.id !== item.id && other.text === item.text))
      return true;
    return matchingRows(item, thread).length !== 1;
  });
  return next.length === pending.length ? pending : next;
}
