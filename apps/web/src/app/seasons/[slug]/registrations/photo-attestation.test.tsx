// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ORGANIZER_PHOTO_ATTESTATION } from "../../../../content/photo-consent";

/*
 * Audit CONT-Q3: adding a player's photo records the organizer's attestation
 * (`organizer_upload_attestation`, server/media/actions.ts). Both ways an
 * organizer adds one must SHOW what they are attesting to.
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../../../../server/media/actions", () => ({
  attachMedia: vi.fn(),
  removePlayerPhoto: vi.fn(),
  requestMediaUpload: vi.fn(),
}));
vi.mock("../../../../server/competition/actions", () => ({
  drivePickerConfigAction: vi.fn(() => Promise.resolve(null)),
  photoTargetsAction: vi.fn(() => Promise.resolve([])),
}));
vi.mock("../../../../lib/google-drive", () => ({
  downloadDriveFile: vi.fn(),
  hasFreshDriveToken: vi.fn(() => false),
  pickDriveFiles: vi.fn(),
  preloadGoogle: vi.fn(),
  requestDriveToken: vi.fn(),
}));
vi.mock("@desiauction/ui", async (original) => ({
  ...(await original<typeof import("@desiauction/ui")>()),
  useToast: () => vi.fn(),
}));

const { PlayerPhotoUploader } = await import("./player-photo-uploader");
const { PhotoImportPanel } = await import("./photo-import");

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

function attestation(): string | null | undefined {
  return host.querySelector('[data-testid="photo-attestation"]')?.textContent;
}

describe("the organizer is shown what adding a photo attests", () => {
  it("states that the player or their guardian agreed, and that we record it", () => {
    expect(ORGANIZER_PHOTO_ATTESTATION).toContain("parent or guardian");
    expect(ORGANIZER_PHOTO_ATTESTATION).toContain("We record that you confirmed this");
    expect(ORGANIZER_PHOTO_ATTESTATION).toContain("confirmed adult");
  });

  it("renders beside the single-photo uploader", () => {
    act(() => {
      root.render(
        <PlayerPhotoUploader slug="s" registrationId="01HZZZZZZZZZZZZZZZZZZZZZZZ" playerName="A" />,
      );
    });
    expect(attestation()).toBe(ORGANIZER_PHOTO_ATTESTATION);
  });

  it("renders in the bulk photo import, above the ways to add photos", async () => {
    await act(async () => {
      root.render(<PhotoImportPanel slug="s" onDone={() => undefined} />);
      await Promise.resolve();
    });
    expect(attestation()).toBe(ORGANIZER_PHOTO_ATTESTATION);
  });
});
