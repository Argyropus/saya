import { expect } from "bun:test";
import { bounded, deferred } from "../harness/barriers";
import type { Scenario } from "../harness/runner";

export const scenario: Scenario = {
  id: "catalog-after-send",
  async run({ page, bridge, url, log }) {
    const room = bridge.data.rooms.find((item) => item.readable && item.unread > 0);
    if (!room) throw new Error("Missing synthetic unread room");
    const initialUnread = room.unread;
    const requested = deferred<void>();
    const release = deferred<void>();
    let submitted = false;
    let refreshed = 0;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route("**/api/send", async (route) => {
      const body: { room: string; text: string; dryRun: boolean } = route
        .request()
        .postDataJSON();
      if (!body.dryRun) {
        submitted = true;
        room.unread = 0;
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
    await page.route("**/api/rooms", async (route) => {
      if (submitted) {
        refreshed++;
        requested.resolve();
        await bounded(release.promise, "release quiet catalog");
      }
      await route.continue();
    });
    try {
      await page.goto(`${url}/#/room/${room.id}`);
      const badge = page.locator(
        `[data-ui="room-row"]:has(a[href="#/room/${room.id}"]) [data-ui="unread-badge"]`,
      );
      await badge.waitFor();
      const input = page.locator('[data-ui="composer-input"]');
      await input.fill("synthetic send");
      await input.press("Enter");
      await bounded(requested.promise, "catalog refreshed after send");
      // The old list remains visible until the authoritative reply arrives.
      expect(await badge.count()).toBe(1);
      expect(await input.isVisible()).toBe(true);
      release.resolve();
      await badge.waitFor({ state: "detached" });
      expect(refreshed).toBe(1);
      expect(await input.isVisible()).toBe(true);
      log("authoritative-unread-refresh", { initialUnread, refreshed });
    } finally {
      release.resolve();
      room.unread = initialUnread;
      await page.unroute("**/api/send");
      await page.unroute("**/api/rooms");
    }
  },
};
