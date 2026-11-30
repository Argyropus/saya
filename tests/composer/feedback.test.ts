import { expect, test } from "bun:test";
import {
  type LocalSend,
  matchingRows,
  reconcileLocalSends,
} from "../../src/features/composer/feedback";

const attempt: LocalSend = {
  id: 1,
  roomId: "a",
  text: "안녕",
  baseline: "9007199254740992",
  status: "submitted",
};
const old = { id: "9007199254740992", fromMe: true, text: "안녕" };
const fresh = { id: "9007199254740993", fromMe: true, text: "안녕" };
const other = { id: "9007199254740994", fromMe: false, text: "안녕" };
const thread = {
  order: [old.id, fresh.id, other.id],
  messages: { [old.id]: old, [fresh.id]: fresh, [other.id]: other },
};

test("only a new own matching row replaces submitted local feedback", () => {
  expect(matchingRows(attempt, thread)).toEqual([fresh.id]);
  expect(reconcileLocalSends([attempt], "a", thread)).toEqual([]);
});

test("unknown, posting, rejected, no baseline and another room stay visible", () => {
  for (const status of ["unknown", "posting", "rejected"] as const) {
    const pending = [{ ...attempt, status }];
    expect(reconcileLocalSends(pending, "a", thread)).toBe(pending);
  }
  const pending = [{ ...attempt, baseline: null }];
  expect(reconcileLocalSends(pending, "a", thread)).toBe(pending);
  expect(reconcileLocalSends([attempt], "b", thread)).toEqual([attempt]);
});

test("repeated text cannot consume one observed message twice", () => {
  const pending = [attempt, { ...attempt, id: 2 }];
  expect(reconcileLocalSends(pending, "a", thread)).toBe(pending);
  const extra = { ...fresh, id: "9007199254740995" };
  const ambiguous = {
    order: [...thread.order, extra.id],
    messages: { ...thread.messages, [extra.id]: extra },
  };
  expect(reconcileLocalSends([attempt], "a", ambiguous)).toEqual([attempt]);
});
