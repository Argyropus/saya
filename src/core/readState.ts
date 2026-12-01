import { compareDecimalIds } from "./ids";

export type ReadStateRoom = {
  roomId: string;
  memberCount: number | null;
  unread: number | null;
  members: readonly { userId: string; watermark: string | null }[];
};

const decimal = (value: unknown): value is string =>
  typeof value === "string" && /^(0|[1-9][0-9]{0,19})$/.test(value);

function count(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
    ? value
    : null;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The fork's optional extension is decoded separately from the pinned contract. */
export function decodeReadState(value: unknown): ReadStateRoom[] | undefined {
  if (!record(value) || value.ok !== true || !Array.isArray(value.rooms))
    return undefined;
  const rooms: ReadStateRoom[] = [];
  const seen = new Set<string>();
  for (const room of value.rooms) {
    if (
      !record(room) ||
      !decimal(room.roomId) ||
      seen.has(room.roomId) ||
      !Array.isArray(room.members)
    )
      return undefined;
    seen.add(room.roomId);
    const members: { userId: string; watermark: string | null }[] = [];
    const users = new Set<string>();
    let complete = true;
    for (const member of room.members) {
      if (
        !record(member) ||
        !decimal(member.userId) ||
        users.has(member.userId) ||
        !(member.watermark === null || decimal(member.watermark))
      ) {
        complete = false;
        break;
      }
      users.add(member.userId);
      members.push({ userId: member.userId, watermark: member.watermark });
    }
    rooms.push({
      roomId: room.roomId,
      memberCount: count(room.memberCount),
      unread: count(room.unread),
      members: complete ? members : [],
    });
  }
  return rooms;
}

/** Current active membership, not a reconstruction of historic membership. */
export function unreadForMessage(
  message: { id: string; roomId: string; senderId: string | null; kind: string },
  state: ReadStateRoom | undefined,
): number | undefined {
  if (
    !state ||
    state.roomId !== message.roomId ||
    !decimal(message.id) ||
    !decimal(message.senderId) ||
    message.kind === "feed" ||
    state.memberCount === null ||
    state.memberCount !== state.members.length ||
    !state.members.some((member) => member.userId === message.senderId)
  )
    return undefined;
  let unread = 0;
  for (const member of state.members) {
    if (member.userId === message.senderId) continue;
    if (!decimal(member.watermark)) return undefined;
    if (compareDecimalIds(member.watermark, message.id) < 0) unread++;
  }
  return unread;
}

const RECONCILE_MS = 15_000;

/**
 * An SSE notification is only an invalidation: pull the authoritative snapshot
 * rather than trusting a delta that may have been lost on reconnect or fan-out.
 * A slow fallback also repairs missing notifications. One request at a time.
 */
export class ReadStateSync {
  private active = false;
  private controller: AbortController | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private queued = false;

  constructor(
    private readonly publish: (rooms: readonly ReadStateRoom[]) => void,
  ) {}

  start(): () => void {
    this.active = true;
    this.refresh();
    return () => {
      this.active = false;
      clearTimeout(this.timer);
      this.timer = undefined;
      this.queued = false;
      this.controller?.abort();
      this.controller = undefined;
      this.publish([]);
    };
  }

  refresh(): void {
    if (!this.active) return;
    if (this.controller) {
      this.queued = true;
      return;
    }
    clearTimeout(this.timer);
    this.timer = undefined;
    const controller = new AbortController();
    this.controller = controller;
    const live = () =>
      this.active && this.controller === controller && !controller.signal.aborted;
    void (async () => {
      try {
        const response = await fetch("/api/read-state", {
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        });
        const rooms = response.ok
          ? decodeReadState(await response.json())
          : undefined;
        if (live()) this.publish(rooms ?? []);
      } catch {
        // No guessed receipt when the core is absent or the snapshot fails.
        if (live()) this.publish([]);
      } finally {
        if (live()) {
          this.controller = undefined;
          if (this.queued) {
            this.queued = false;
            this.refresh();
          } else {
            this.timer = setTimeout(() => this.refresh(), RECONCILE_MS);
          }
        }
      }
    })();
  }
}
