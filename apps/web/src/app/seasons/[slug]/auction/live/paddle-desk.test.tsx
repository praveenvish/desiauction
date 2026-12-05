// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ClaimPaddleForm, HandBackPaddle } from "./paddle-desk";

// jsdom has <dialog> but not its modal API.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

const byTestId = (id: string): HTMLElement => {
  const node = host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (node === null) throw new Error(`Missing ${id}`);
  return node;
};
const selectOf = (id: string) => byTestId(id) as HTMLSelectElement;
const buttonOf = (id: string) => byTestId(id) as HTMLButtonElement;
const click = (node: HTMLElement) => {
  act(() => {
    node.click();
  });
};

describe("the one-tap claim (PROD-03)", () => {
  it("pre-selects the only granted team, and sends nothing until the tap", () => {
    const onClaim = vi.fn();
    act(() => {
      root.render(
        <ClaimPaddleForm teams={[{ id: "t1", name: "Kings" }]} onClaim={onClaim} loading={false} />,
      );
    });
    expect(selectOf("claim-team").value).toBe("t1");
    expect(buttonOf("claim-paddle").disabled).toBe(false);
    expect(onClaim).not.toHaveBeenCalled();
    click(byTestId("claim-paddle"));
    expect(onClaim).toHaveBeenCalledExactlyOnceWith("t1");
  });

  it("pre-selects nothing when two teams are granted", () => {
    const onClaim = vi.fn();
    act(() => {
      root.render(
        <ClaimPaddleForm
          teams={[
            { id: "t1", name: "Kings" },
            { id: "t2", name: "Tigers" },
          ]}
          onClaim={onClaim}
          loading={false}
        />,
      );
    });
    expect(selectOf("claim-team").value).toBe("");
    expect(buttonOf("claim-paddle").disabled).toBe(true);
    expect(onClaim).not.toHaveBeenCalled();
  });
});

describe("handing the paddle back (UX-Q3)", () => {
  it("asks first while a player is on the block, and only the confirm releases", () => {
    const onRelease = vi.fn();
    act(() => {
      root.render(
        <HandBackPaddle onBlock playerName="Asha" onRelease={onRelease} loading={false} />,
      );
    });
    click(byTestId("release-paddle"));
    expect(onRelease).not.toHaveBeenCalled();
    expect(byTestId("release-warning").textContent).toContain("Asha is on the block");
    click(byTestId("keep-paddle"));
    expect(onRelease).not.toHaveBeenCalled();
    click(byTestId("release-paddle"));
    click(byTestId("confirm-release"));
    expect(onRelease).toHaveBeenCalledOnce();
  });

  it("stays one tap between players", () => {
    const onRelease = vi.fn();
    act(() => {
      root.render(
        <HandBackPaddle onBlock={false} playerName={null} onRelease={onRelease} loading={false} />,
      );
    });
    click(byTestId("release-paddle"));
    expect(onRelease).toHaveBeenCalledOnce();
  });
});
