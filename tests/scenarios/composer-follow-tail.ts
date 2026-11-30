import assert from "node:assert/strict";
import type { Scenario } from "../harness/runner";
import { auditThread, restoredBarrier } from "../visual/thread-anchor";

export const scenario: Scenario = {
  id: "composer-follow-tail",
  async run({ page, bridge, url, log }) {
    const room = bridge.data.rooms[0];
    assert.ok(room);
    const rows = bridge.data.messages.get(room.id);
    assert.ok(rows);
    const last = rows.at(-1);
    assert.ok(last);
    const text = "synthetic local send";
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 820 });
      await page.goto(`${url}/#/room/${room.id}`);
      const wall = page.locator('[data-ui="thread-wall"]');
      await wall.locator('[data-ui="thread-turns"]').waitFor();
      await page.waitForFunction(() => {
        const el = document.querySelector<HTMLElement>(
          '[data-ui="thread-wall"]',
        );
        return el && el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
      });
      const before = await auditThread(page);
      const box = await wall.boundingBox();
      assert.ok(box);
      const reading = await restoredBarrier(page, {
        mode: "reading-anchor",
        minGeneration: before.generation + 1,
      });
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -900);
      await reading();
      const away = await auditThread(page);
      assert.ok(away.remaining > 48, "Must be reading above the tail");

      const input = page.locator('[data-ui="composer-input"]');
      await input.fill(text);
      const following = await restoredBarrier(page, {
        mode: "follow-tail",
        minGeneration: away.generation + 1,
      });
      await page.locator('[data-ui="composer-send"]').click();
      // The fixture may report a desktop draft. Explicitly consent if needed.
      const confirm = page.locator('[data-ui="composer-confirm"]');
      await page
        .locator('[data-ui="composer-confirm"], [data-ui="composer-submitted"]')
        .first()
        .waitFor();
      if (await confirm.isVisible()) await confirm.click();
      await following();
      const after = await auditThread(page);
      assert.ok(after.remaining <= 1, "Local send must return to tail");

      const latest = rows.at(-1);
      assert.ok(latest);
      const message = {
        ...last,
        id: (BigInt(latest.id) + 1n).toString(),
        fromMe: true,
        text,
      };
      rows.push(message);
      const appended = await restoredBarrier(page, {
        mode: "follow-tail",
      });
      bridge.emit("message", { ok: true, message });
      await wall.locator(`[data-message-id="${message.id}"]`).waitFor();
      await appended();
      await page.waitForFunction(() => {
        const el = document.querySelector<HTMLElement>(
          '[data-ui="thread-wall"]',
        );
        return el && el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
      });
      const observed = await auditThread(page);
      assert.ok(observed.remaining <= 1, "Readback must stay at tail");
      // Mimic focus/layout-driven movement (no wheel, touch, or key intent).
      // It must not turn follow-tail into a reading anchor.
      await wall.evaluate((element) => {
        element.scrollTop = Math.max(0, element.scrollTop - 100);
      });
      const atBottom = () =>
        page.waitForFunction(() => {
          const el = document.querySelector<HTMLElement>(
            '[data-ui="thread-wall"]',
          );
          return (
            el &&
            el.dataset.scrollMode === "follow-tail" &&
            el.scrollHeight - el.clientHeight - el.scrollTop <= 1
          );
        });
      await atBottom();

      const reply = {
        ...message,
        id: (BigInt(message.id) + 1n).toString(),
        fromMe: false,
        text: "synthetic incoming reply",
      };
      rows.push(reply);
      bridge.emit("message", { ok: true, message: reply });
      await wall.locator(`[data-message-id="${reply.id}"]`).waitFor();
      await atBottom();
      const received = await auditThread(page);
      assert.ok(received.remaining <= 1, "Incoming reply must stay visible");

      const readOlder = await restoredBarrier(page, {
        mode: "reading-anchor",
        minGeneration: received.generation + 1,
      });
      const nextBox = await wall.boundingBox();
      assert.ok(nextBox);
      await page.mouse.move(
        nextBox.x + nextBox.width / 2,
        nextBox.y + nextBox.height / 2,
      );
      await page.mouse.wheel(0, -900);
      await readOlder();
      const older = await auditThread(page);
      const nextReply = {
        ...reply,
        id: (BigInt(reply.id) + 1n).toString(),
      };
      rows.push(nextReply);
      const kept = await restoredBarrier(page, {
        mode: "reading-anchor",
        records: older.records + 1,
      });
      bridge.emit("message", { ok: true, message: nextReply });
      await kept();
      const stayed = await auditThread(page);
      assert.ok(stayed.remaining > 48, "Manual reading must not jump down");
      log("local-send-follows-tail", {
        width, away, after, observed, received, older, stayed,
      });
      // Reset the fixture for the second viewport.
      rows.splice(-3);
    }
  },
};
