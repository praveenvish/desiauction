// @vitest-environment jsdom
import { ToastProvider } from "@desiauction/ui";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ShareRegistration } from "./share-registration";

/*
 * PROD-07 (audit 2026-12): the share box called every season's link a
 * "Public registration link", including a private season's, and never said
 * that publishing would give players a league page to look at.
 */

beforeAll(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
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

function render(listed: boolean): void {
  act(() => {
    root.render(
      <ToastProvider>
        <ShareRegistration slug="riverside-27" open listed={listed} seasonName="Riverside 27" />
      </ToastProvider>,
    );
  });
}

describe("ShareRegistration wording", () => {
  it("a private season: plain label, who can register, and what publishing adds", () => {
    render(false);
    expect(host.querySelector('[aria-label="Registration link"]')).not.toBeNull();
    const note = host.querySelector('[data-testid="share-private-note"]');
    expect(note?.textContent).toContain("Only people with this link can register");
    expect(note?.textContent).toContain("the league page is not public");
    expect(note?.textContent).toContain("Publish the season");
    expect(host.innerHTML).not.toContain("Public registration link");
  });

  it("a published season: same label, no private note", () => {
    render(true);
    expect(host.querySelector('[aria-label="Registration link"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="share-private-note"]')).toBeNull();
    expect(host.innerHTML).not.toContain("Public registration link");
  });
});
