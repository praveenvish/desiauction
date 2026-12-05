import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * PROD-07 (audit 2026-12, founder D5): THE SIGN-IN STEP OF A REGISTRATION LINK
 * NAMES THE LEAGUE.
 *
 * A private season's registration link redirects a signed-out player to
 * `/login?next=/seasons/<slug>/register`. The page now names the season — read
 * on the server from that slug, and only while its registration is open. An
 * unknown slug, a season not taking registrations, a `next` that is not a
 * registration link, and anything else on the URL (`?name=`) all leave the
 * page exactly as it was.
 */

const { lookup, mode } = vi.hoisted(() => ({
  lookup: vi.fn<(slug: string) => Promise<{ name: string; status: string } | null>>(),
  mode: { otp: "none" },
}));

vi.mock("../../server/competition/resolve", () => ({ publicCompetitionBySlug: lookup }));
vi.mock("../../env", () => ({
  env: {
    get OTP_PROVIDER() {
      return mode.otp;
    },
    get LOGIN_DEFAULT_METHOD() {
      return mode.otp === "none" ? "email" : "phone";
    },
    PUBLIC_BASE_URL: "http://127.0.0.1:3210",
  },
}));
vi.mock("next/headers", () => ({ cookies: () => Promise.resolve({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("../../server/auth/sessions", () => ({ RETURNING_COOKIE: "da_returning" }));
vi.mock("../../server/auth/actions", () => ({
  currentSession: () => Promise.resolve(null),
  requestEmailLoginAction: vi.fn(),
  verifyEmailLoginAction: vi.fn(),
  requestOtpAction: vi.fn(),
  verifyOtpAction: vi.fn(),
  startPasskeyLoginAction: vi.fn(),
  finishPasskeyLoginAction: vi.fn(),
}));
vi.mock("../../lib/telemetry", () => ({ track: vi.fn() }));

const { registrationSeasonName } = await import("./register-season");
const { default: LoginPage } = await import("./page");

const OPEN = { name: "Riverside Premier League 2027", status: "registration_open" };

async function renderLogin(params: Record<string, string>): Promise<string> {
  const tree = await LoginPage({ searchParams: Promise.resolve(params) });
  return renderToStaticMarkup(tree);
}

beforeEach(() => {
  lookup.mockReset();
  mode.otp = "none";
});

describe("registrationSeasonName", () => {
  it("names an open season, looked up by the slug in next", async () => {
    lookup.mockResolvedValue(OPEN);
    await expect(registrationSeasonName("/seasons/riverside-27/register")).resolves.toBe(OPEN.name);
    expect(lookup).toHaveBeenCalledWith("riverside-27");
  });

  it("keeps the share ref on the link and still names the season", async () => {
    lookup.mockResolvedValue(OPEN);
    await expect(
      registrationSeasonName("/seasons/riverside-27/register?ref=whatsapp"),
    ).resolves.toBe(OPEN.name);
    expect(lookup).toHaveBeenCalledWith("riverside-27");
  });

  it("says nothing for a slug that does not exist", async () => {
    lookup.mockResolvedValue(null);
    await expect(registrationSeasonName("/seasons/no-such-season/register")).resolves.toBeNull();
  });

  it.each(["draft", "setup", "registration_closed"])(
    "says nothing for a season whose status is %s",
    async (status) => {
      lookup.mockResolvedValue({ ...OPEN, status });
      await expect(registrationSeasonName("/seasons/riverside-27/register")).resolves.toBeNull();
    },
  );

  it.each([
    undefined,
    "/home",
    "/seasons/riverside-27",
    "/seasons/riverside-27/registrations",
    "/seasons/riverside-27/auction",
    "https://evil.example/seasons/riverside-27/register",
    "//evil.example/seasons/riverside-27/register",
    "/seasons/riverside-27/register\n<script>",
  ])("does not look anything up for next=%s", async (next) => {
    lookup.mockResolvedValue(OPEN);
    await expect(registrationSeasonName(next)).resolves.toBeNull();
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("the sign-in page reached from a registration link", () => {
  it("names the league while its registration is open (email-only sign-in)", async () => {
    lookup.mockResolvedValue(OPEN);
    const html = await renderLogin({ next: "/seasons/riverside-27/register" });
    expect(html).toContain(`<h1>Register for ${OPEN.name}</h1>`);
    expect(html).not.toContain("Register to play");
  });

  it("names the league with phone codes on too", async () => {
    mode.otp = "dev";
    lookup.mockResolvedValue(OPEN);
    const html = await renderLogin({ next: "/seasons/riverside-27/register", method: "phone" });
    expect(html).toContain(`<h1>Register for ${OPEN.name}</h1>`);
    expect(html).toContain("First, your number");
  });

  it("shows the generic page for an unknown slug", async () => {
    lookup.mockResolvedValue(null);
    const html = await renderLogin({ next: "/seasons/no-such-season/register" });
    expect(html).toContain("<h1>Register to play</h1>");
  });

  it("shows the generic page for a season not taking registrations", async () => {
    lookup.mockResolvedValue({ ...OPEN, status: "registration_closed" });
    const html = await renderLogin({ next: "/seasons/riverside-27/register" });
    expect(html).toContain("<h1>Register to play</h1>");
    expect(html).not.toContain(OPEN.name);
  });

  it("shows the generic page when next is not a registration link", async () => {
    lookup.mockResolvedValue(OPEN);
    const html = await renderLogin({ next: "/seasons/riverside-27" });
    expect(html).not.toContain(OPEN.name);
    expect(html).not.toContain("Register");
    expect(lookup).not.toHaveBeenCalled();
  });

  it("ignores a name= parameter: only the server's lookup is ever printed", async () => {
    lookup.mockResolvedValue(null);
    const generic = await renderLogin({
      next: "/seasons/no-such-season/register",
      name: "Official Refund Desk",
    });
    expect(generic).not.toContain("Official Refund Desk");
    expect(generic).toContain("<h1>Register to play</h1>");

    lookup.mockResolvedValue(OPEN);
    const named = await renderLogin({
      next: "/seasons/riverside-27/register",
      name: "Official Refund Desk",
    });
    expect(named).not.toContain("Official Refund Desk");
    expect(named).toContain(`<h1>Register for ${OPEN.name}</h1>`);
  });
});
