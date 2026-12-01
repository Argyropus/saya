import { describe, expect, test } from "bun:test";
import { decodeReadState, unreadForMessage } from "./readState";

describe("fork read state", () => {
  const message = {
    id: "9007199254740993",
    roomId: "1",
    senderId: "2",
    kind: "text",
  };
  const snapshot = (watermark: string | null) =>
    decodeReadState({
      ok: true,
      rooms: [
        {
          roomId: "1",
          memberCount: 3,
          unread: 0,
          members: [
            { userId: "2", watermark: "0" },
            { userId: "3", watermark },
            { userId: "4", watermark: "9007199254740993" },
          ],
        },
      ],
    })?.[0];

  test("uses exact decimal comparison and excludes the sender", () => {
    expect(unreadForMessage(message, snapshot("9007199254740992"))).toBe(1);
    expect(unreadForMessage(message, snapshot("9007199254740993"))).toBe(0);
  });

  test("unknown or incomplete membership hides the receipt", () => {
    expect(unreadForMessage(message, snapshot(null))).toBeUndefined();
    expect(unreadForMessage(message, undefined)).toBeUndefined();
    const full = snapshot("0");
    if (!full) throw new Error("snapshot should decode");
    expect(
      unreadForMessage(message, { ...full, memberCount: 4 }),
    ).toBeUndefined();
  });

  test("rejects numeric wire identifiers", () => {
    expect(decodeReadState({ ok: true, rooms: [{ roomId: 1 }] })).toBeUndefined();
  });
});
