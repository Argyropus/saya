import { expect } from "bun:test";
import { bounded, deferred } from "../harness/barriers";
import { domBarrier } from "../harness/browser-barriers";
import type { Scenario } from "../harness/runner";

export const scenario: Scenario = {
  id: "composer-fast-typing",
  async run({ page, bridge, url, log }) {
    const room = bridge.data.rooms.find((item) => item.readable);
    if (!room) throw new Error("Missing synthetic room");
    const previewStarted = deferred<void>();
    const releasePreview = deferred<void>();
    const postStarted = deferred<void>();
    const releasePost = deferred<void>();
    const writes: string[] = [];
    await page.route("**/api/send", async (route) => {
      const body: { room: string; text: string; dryRun: boolean } = route
        .request()
        .postDataJSON();
      if (body.dryRun) {
        previewStarted.resolve();
        await bounded(releasePreview.promise, "release preview");
      } else {
        writes.push(body.text);
        postStarted.resolve();
        await bounded(releasePost.promise, "release write");
      }
      await route.fulfill({
        json: {
          ok: true,
          submitted: !body.dryRun,
          dryRun: body.dryRun,
          roomId: body.room,
          room: room.title,
          length: body.text.length,
          wouldClearDraft: false,
        },
      });
    });
    try {
      await page.goto(`${url}/#/room/${room.id}`);
      const input = page.locator('[data-ui="composer-input"]');
      await input.fill("synthetic first");
      await input.press("Enter");
      await bounded(previewStarted.promise, "preview started");
      expect(await input.inputValue()).toBe("");
      await page.keyboard.insertText("synthetic next");
      expect(await input.inputValue()).toBe("synthetic next");
      releasePreview.resolve();
      await bounded(postStarted.promise, "write started");
      expect(writes).toEqual(["synthetic first"]);
      await page.keyboard.insertText(" continued");
      const submitted = await domBarrier(page, '[data-ui="composer-submitted"]');
      releasePost.resolve();
      await submitted.wait();
      expect(await input.inputValue()).toBe("synthetic next continued");
      expect(writes).toEqual(["synthetic first"]);
      log("independent-drafts-during-send", { writes });
    } finally {
      releasePreview.resolve();
      releasePost.resolve();
      await page.unroute("**/api/send");
    }
  },
};
