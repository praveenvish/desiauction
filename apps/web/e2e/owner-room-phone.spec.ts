import { devices, expect, test, type Page } from "@playwright/test";

import { issuePaddleTo, queueAllFromSetup } from "./auction-tabs";
import { latestOtp } from "./otp";

/*
 * THE BID BUTTON ON A 360px (AND 320px) PHONE, WITH A LONG TEAM NAME (UX-01 / QA-01).
 *
 * The owner room's header named the team and paddle; when that name was longer
 * than the phone (about 26 letters at 360px), an ear-only separator inside it
 * escaped its clip and widened the page. The phone then laid the room out
 * wider than the screen, and the pinned Bid button landed below and to the
 * right of what the owner could see — on the night, mid-lot. Nothing caught it
 * because every other suite used short team names.
 */

const STAMP = String(Date.now()).slice(-8);
const COLD = { timeout: 30_000 } as const;
// 40 characters: past the 26 that broke a 360px screen and the 32 that broke 390px.
const LONG_TEAM = "Mumbai Mavericks Cricket Club United XI!";
// A long player name, for the lot card at 320px.
const LONG_PLAYER = "Venkatasubramanian Ramachandran Krishnamurthy";

async function otpLogin(page: Page, phone: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Mobile number").fill(phone);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByTestId("login-form")).toHaveAttribute("data-step", "code", COLD);
  await page.getByLabel("6-digit code").clear();
  await page.getByLabel("6-digit code").pressSequentially(await latestOtp(phone));
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await expect(page).not.toHaveURL(/\/login/, COLD);
  if (page.url().includes("/onboarding")) {
    await page.getByLabel("What should we call you?").fill("Phone Tester");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(/\/home/);
  }
}

test("a 40-character team name keeps the Bid button on a 360px phone", async ({ browser }) => {
  test.setTimeout(240_000);
  expect(LONG_TEAM).toHaveLength(40);
  const desk = await browser.newContext();
  const organizer = await desk.newPage();
  await otpLogin(organizer, `84${STAMP}`);

  await organizer.goto("/orgs");
  await organizer.getByTestId("new-org").click();
  await organizer.getByLabel("Club name").filter({ visible: true }).fill(`Phone Org ${STAMP}`);
  await organizer.getByRole("button", { name: "Create club" }).click();
  await expect(organizer.getByTestId("org-name")).toBeVisible();

  await organizer.goto("/seasons");
  await organizer.getByTestId("new-season").click();
  await organizer.getByLabel("Season name").filter({ visible: true }).fill(`Phone Cup ${STAMP}`);
  await organizer.getByLabel("Location").fill("Kalyan");
  await organizer.getByLabel("Starts on").fill("2026-08-01");
  await organizer.getByLabel("Ends on").fill("2026-09-15");
  await organizer.getByRole("button", { name: "Create season" }).click();
  await expect(organizer.getByTestId("competition-status")).toHaveText("draft");
  const seasonUrl = organizer.url();
  const slug = new URL(seasonUrl).pathname.split("/")[2] ?? "";

  await organizer.goto(`${seasonUrl}/teams`);
  for (const team of [LONG_TEAM, "Thane Tuskers"]) {
    await organizer.getByTestId("open-add-team").click();
    await organizer.getByLabel("Team name").filter({ visible: true }).fill(team);
    await organizer.getByTestId("add-team-workspace").click();
    await expect(organizer.getByTestId("teams-list")).toContainText(team);
  }
  await organizer.goto(seasonUrl);
  await organizer.getByTestId("advance-status").click();
  await expect(organizer.getByTestId("competition-status")).toHaveText("setup");
  await organizer.getByTestId("advance-status").click();
  await expect(organizer.getByTestId("competition-status")).toHaveText("registration open");
  await organizer.getByTestId("open-dashboard").click();
  await expect(organizer.getByTestId("stat-row")).toHaveAttribute("data-hydrated", "true", COLD);
  await organizer.getByTestId("open-import").click();
  await organizer.getByTestId("import-textarea").evaluate(
    (el, csv) => {
      (el as HTMLTextAreaElement).value = csv;
    },
    ["name,phone,role,base_price_band", `${LONG_PLAYER},9${STAMP}5,batter,C`].join("\n"),
  );
  await organizer.getByTestId("import-preview-btn").click();
  await expect(organizer.getByTestId("import-preview")).toContainText("1 valid", COLD);
  await organizer.getByTestId("import-commit").click();
  await organizer.getByLabel("Select all on page").check();
  await organizer.getByTestId("bulk-approve").click();
  await expect(organizer.getByTestId("stat-approved")).toContainText("1");
  await organizer.goto(seasonUrl);
  await organizer.getByTestId("advance-status").click();
  await expect(organizer.getByTestId("competition-status")).toHaveText("registration closed");

  await organizer.getByTestId("open-auction").click();
  await expect(organizer.getByTestId("auction-panel")).toHaveAttribute(
    "data-hydrated",
    "true",
    COLD,
  );
  await organizer.getByTestId("accept-short-squads").check();
  await organizer.getByTestId("create-auction").click();
  await expect(organizer.getByTestId("auction-status")).toHaveText("scheduled", COLD);
  // The long-named team's paddle first, so it is the one the room bids with.
  for (const team of [LONG_TEAM, "Thane Tuskers"]) {
    await issuePaddleTo(organizer, team);
  }
  await queueAllFromSetup(organizer);
  await expect(organizer.getByTestId("lot-L001")).toContainText("queued", COLD);
  await organizer.getByTestId("accept-short-open").check();
  await organizer.getByTestId("auction-open").click();
  await expect(organizer.getByTestId("auction-status")).toHaveText("live", COLD);

  // The same person on a phone, in the room, with a lot open.
  const phone = await browser.newContext({
    ...devices["Pixel 5"],
    viewport: { width: 360, height: 800 },
    storageState: await desk.storageState(),
  });
  const room = await phone.newPage();
  await room.goto(`/seasons/${slug}/auction/live`);
  await expect(room.getByTestId("live-panel")).toHaveAttribute("data-hydrated", "true", COLD);
  const switcher = room.getByTestId("paddle-switcher");
  if ((await switcher.count()) > 0) {
    await switcher.selectOption({ label: `P01 · ${LONG_TEAM}` });
  }
  await expect(room.getByTestId("ribbon-viewer")).toContainText("P01", COLD);
  await room.getByTestId("conduct-open-lot").click();
  await expect(room.getByTestId("current-lot")).toBeVisible(COLD);
  await expect(room.getByTestId("current-lot")).toContainText(LONG_PLAYER.split(" ")[0] ?? "");
  const bid = room.getByTestId("bid-next");
  await expect(bid).toBeEnabled(COLD);

  // 360x800 (Pixel 5), a short 360x640 phone, and the narrowest still sold —
  // first with the lot open, then with the dock's extra state line showing.
  const sizes = [
    { width: 360, height: 800 },
    { width: 360, height: 640 },
    { width: 320, height: 640 },
  ];
  for (const size of sizes) {
    await test.step(`open lot ${String(size.width)}x${String(size.height)}`, async () => {
      await room.setViewportSize(size);
      await room.evaluate(() => {
        window.scrollTo(0, 0);
      });
      await expect(bid).toBeEnabled();
      await expectFits(room, size);
    });
  }
  await bid.click();
  await expect(room.getByTestId("dock-state")).toBeVisible(COLD);
  for (const size of sizes) {
    await test.step(`leading ${String(size.width)}x${String(size.height)}`, async () => {
      await room.setViewportSize(size);
      await room.evaluate(() => {
        window.scrollTo(0, 0);
      });
      await expectFits(room, size);
    });
  }

  await phone.close();
  await desk.close();
});

/**
 * Everything the owner needs, inside the screen. `scrollWidth` alone cannot
 * say so: the room's `overflow-x: clip` (live.css) hides a too-wide header
 * instead of widening the page, so a cut-off paddle number would still pass.
 * Each element's OWN right edge is measured instead.
 */
async function expectFits(room: Page, size: { width: number; height: number }): Promise<void> {
  const facts = await room.evaluate(() => {
    const rightOf = (selector: string): number[] =>
      [...document.querySelectorAll(selector)]
        .map((node) => node.getBoundingClientRect())
        // The ear-only cells are 1px boxes clipped to nothing; skip them.
        .filter((rect) => rect.width > 1 && rect.height > 1)
        .map((rect) => rect.right);
    const bar = document.querySelector(".owner-bidbar")?.getBoundingClientRect() ?? null;
    const page = document.querySelector(".live-page");
    return {
      inner: window.innerWidth,
      scroll: document.documentElement.scrollWidth,
      header: rightOf('[data-theme="floodlight"] > header'),
      ribbon: rightOf(
        ".status-ribbon--room .ribbon-right > *, .status-ribbon--room .ribbon-auction, .status-ribbon--room .ribbon-progress",
      ),
      viewer: rightOf('[data-testid="ribbon-viewer"], .ribbon-viewer-paddle'),
      card: rightOf('[data-testid="current-lot"]'),
      barHeight: bar === null ? null : bar.height,
      reserve: page === null ? 0 : Number.parseFloat(getComputedStyle(page).paddingBottom),
    };
  });
  expect(facts.inner).toBe(size.width);
  expect(facts.scroll).toBeLessThanOrEqual(facts.inner);
  for (const right of [...facts.header, ...facts.ribbon, ...facts.viewer, ...facts.card]) {
    expect(right).toBeLessThanOrEqual(facts.inner + 0.5);
  }
  expect(facts.viewer.length).toBeGreaterThan(0);
  // The header keeps the paddle number, even when the team name has to give way.
  await expect(room.getByTestId("ribbon-viewer").locator(".ribbon-viewer-paddle")).toBeVisible();

  // The Bid button sits wholly inside the visible screen…
  const box = await room.getByTestId("bid-next").boundingBox();
  expect(box).not.toBeNull();
  if (box !== null) {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height);
  }
  // …and the pinned dock, with its extra state line, fits the room the page
  // keeps for it, so nothing at the foot of the room ends under it.
  expect(facts.barHeight).not.toBeNull();
  expect(facts.barHeight ?? Infinity).toBeLessThanOrEqual(facts.reserve);
}
