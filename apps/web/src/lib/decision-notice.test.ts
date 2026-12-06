import { describe, expect, it } from "vitest";

import { noticeLine } from "./decision-notice";

// Audit PROD-06: the toast names the channel the queue will really use.
describe("noticeLine", () => {
  const none = { whatsapp: 0, sms: 0, email: 0, unreachable: 0 };

  it("never promises an SMS when only an email will go", () => {
    expect(noticeLine({ ...none, email: 1 })).toBe("Email on its way");
  });

  it("names every channel in use", () => {
    expect(noticeLine({ ...none, sms: 2, email: 3 })).toBe("SMS and email on their way");
    expect(noticeLine({ whatsapp: 1, sms: 1, email: 1, unreachable: 0 })).toBe(
      "WhatsApp, SMS and email on their way",
    );
  });

  it("tells the organizer when nobody can be reached", () => {
    expect(noticeLine({ ...none, unreachable: 1 })).toBe("No message channel — tell them yourself");
    expect(noticeLine({ ...none, email: 4, unreachable: 2 })).toBe(
      "Email on its way · 2 with no channel — tell them yourself",
    );
  });

  it("says nothing when nobody was decided", () => {
    expect(noticeLine(none)).toBeNull();
    expect(noticeLine(undefined)).toBeNull();
  });
});
