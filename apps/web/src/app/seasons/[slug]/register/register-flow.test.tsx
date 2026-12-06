// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * THE "MOBILE" STEP IN BOTH MODES (audit 2026-12).
 *
 * With phone codes on, an account with no number verifies one by code before
 * anything else, as it always has. With phone codes off (OTP_PROVIDER=none) no
 * code can be sent, and the step used to wait for one for ever: it is now one
 * field and Continue, with no code requested and nothing written to the
 * account — the number rides the registration as unverified contact data.
 */

const requestPhoneChangeAction = vi.fn(() => Promise.resolve({ step: "idle" as const }));
const submitRegistrationAction = vi.fn<
  (slug: string, previous: unknown, form: FormData) => Promise<{ done: true }>
>(() => Promise.resolve({ done: true }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../../../../server/auth/actions", () => ({
  updateProfileAction: vi.fn(() => Promise.resolve({ saved: true })),
  requestPhoneChangeAction,
  confirmPhoneChangeAction: vi.fn(() => Promise.resolve({ step: "idle" })),
  logoutToAction: vi.fn(),
}));
vi.mock("../../../../server/competition/actions", () => ({
  submitRegistrationAction,
  withdrawMyRegistrationAction: vi.fn(),
}));
vi.mock("../../../../server/media/actions", () => ({
  attachOwnPhoto: vi.fn(),
  requestOwnPhotoUpload: vi.fn(),
}));
vi.mock("../../../../lib/telemetry", () => ({ track: vi.fn() }));

const { RegisterFlow } = await import("./register-flow");

beforeAll(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  window.localStorage.clear();
  requestPhoneChangeAction.mockClear();
  submitRegistrationAction.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

function render(phoneCodes: boolean, phone: string | null = null): void {
  act(() => {
    root.render(
      <RegisterFlow
        slug="test-cup"
        competitionName="Test Cup"
        listed
        phone={phone}
        initialName="Asha Rao"
        initialPhotoUrl={null}
        source=""
        roles={[{ key: "batter", label: "Batter" }]}
        attributes={[]}
        profileDefaults={null}
        phoneCodes={phoneCodes}
      />,
    );
  });
}

const byTestId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** Set a controlled input the way React notices. */
function type(input: HTMLInputElement, value: string): void {
  // React tracks the value it last rendered; the prototype's own setter is
  // the one that makes the change visible to its onChange.
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called with `input` below
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function click(element: HTMLElement | null): void {
  act(() => {
    element?.click();
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("phone codes OFF — the mobile step is a plain contact field", () => {
  it("asks for the number with one field, one Continue and honest copy — no code", () => {
    render(false);
    const step = byTestId("register-step-mobile");
    expect(step).not.toBeNull();
    expect(step?.textContent).toContain("isn't verified");
    expect(step?.textContent).toContain("organizer uses this number");
    expect(step?.textContent).not.toMatch(/text a code|Send code/i);
    expect(byTestId("register-phone-send")).toBeNull();
    expect(byTestId("register-contact-continue")?.textContent).toBe("Continue");
  });

  it("refuses a number that is not an Indian mobile, in place", () => {
    render(false);
    type(byTestId("register-contact-phone") as HTMLInputElement, "12345");
    click(byTestId("register-contact-continue"));
    expect(byTestId("register-step-mobile")?.textContent).toContain("10 digits starting 6–9");
    expect(byTestId("register-step-role")).toBeNull();
  });

  it("refuses a placeholder number by the import's own rule", () => {
    render(false);
    type(byTestId("register-contact-phone") as HTMLInputElement, "98765 43210");
    click(byTestId("register-contact-continue"));
    expect(byTestId("register-step-mobile")?.textContent).toContain("placeholder");
    expect(byTestId("register-step-role")).toBeNull();
  });

  it("returns to the Mobile step with the server's words when it refuses the number", async () => {
    submitRegistrationAction.mockResolvedValueOnce({
      code: "invalid_contact_phone",
      error: "Enter your own mobile number — from the server.",
    } as never);
    render(false);
    type(byTestId("register-contact-phone") as HTMLInputElement, "91234 56780");
    click(byTestId("register-contact-continue"));
    click(host.querySelector<HTMLInputElement>('input[name="role"][value="batter"]'));
    click(byTestId("register-continue"));
    click(byTestId("register-consent"));
    click(byTestId("register-submit"));
    await settle();
    expect(byTestId("register-step-mobile")?.textContent).toContain("from the server");
  });

  it("walks to a submit that carries the number, and never asks for a code", async () => {
    render(false);
    type(byTestId("register-contact-phone") as HTMLInputElement, "91234 56780");
    click(byTestId("register-contact-continue"));
    expect(byTestId("register-step-role")?.textContent).toContain("+91 91234 56780 · not verified");

    click(host.querySelector<HTMLInputElement>('input[name="role"][value="batter"]'));
    click(byTestId("register-continue"));
    expect(byTestId("register-summary-contact")?.textContent).toContain("not verified");
    // A number typed here is never messaged automatically: no WhatsApp tick.
    expect(byTestId("register-whatsapp")).toBeNull();

    click(byTestId("register-consent"));
    click(byTestId("register-submit"));
    await settle();

    expect(requestPhoneChangeAction).not.toHaveBeenCalled();
    expect(submitRegistrationAction).toHaveBeenCalledTimes(1);
    const form = submitRegistrationAction.mock.calls[0]?.[2];
    expect(form?.get("contactPhone")).toBe("91234 56780");
    expect(form?.get("role")).toBe("batter");
  });
});

describe("phone codes ON — unchanged: the number is verified by code first", () => {
  it("shows the code flow and keeps every other step behind it", () => {
    render(true);
    expect(byTestId("register-step-mobile")).not.toBeNull();
    expect(byTestId("register-phone-send")?.textContent).toBe("Send code");
    expect(byTestId("register-contact-phone")).toBeNull();
    expect(byTestId("register-step-role")).toBeNull();
  });

  it("sends no contact number for an account that already has a verified one", async () => {
    render(false, "+919876543210");
    expect(byTestId("register-step-mobile")).toBeNull();
    expect(byTestId("register-step-role")?.textContent).toContain("· verified");
    click(host.querySelector<HTMLInputElement>('input[name="role"][value="batter"]'));
    click(byTestId("register-continue"));
    click(byTestId("register-consent"));
    click(byTestId("register-submit"));
    await settle();
    expect(submitRegistrationAction.mock.calls[0]?.[2].get("contactPhone")).toBeNull();
  });
});
