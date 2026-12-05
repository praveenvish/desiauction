"use client";

import { Button, Dialog, Select } from "@desiauction/ui";
import { useState } from "react";

/**
 * THE CLAIM DOOR (PROD-03). An owner granted exactly one team has nothing to
 * choose — the team is pre-selected, so claiming is one tap. Two or more still
 * choose. Nothing is sent until the tap: pre-selecting is not claiming.
 */
export function ClaimPaddleForm({
  teams,
  onClaim,
  loading,
}: {
  /** The teams this person holds a paddle grant for. */
  teams: readonly { id: string; name: string }[];
  onClaim: (teamId: string) => void;
  loading: boolean;
}) {
  const [picked, setPicked] = useState("");
  const only = teams.length === 1 ? (teams[0]?.id ?? "") : "";
  const choice = picked !== "" ? picked : only;
  return (
    <div className="date-row">
      <Select
        label="Team"
        name="claimTeam"
        value={choice}
        onChange={(event) => {
          setPicked(event.target.value);
        }}
        data-testid="claim-team"
      >
        <option value="">Choose…</option>
        {teams.map((team) => (
          <option key={team.id} value={team.id}>
            {team.name}
          </option>
        ))}
      </Select>
      <Button
        onClick={() => {
          onClaim(choice);
        }}
        loading={loading}
        disabled={choice === ""}
        data-testid="claim-paddle"
      >
        Claim paddle
      </Button>
    </div>
  );
}

/**
 * HANDING THE PADDLE BACK (DA-02, UX-Q3). With a player on the block, handing
 * back means no bid on them until the paddle is claimed again — so it asks
 * first. Between players it is harmless and stays one tap.
 */
export function HandBackPaddle({
  onBlock,
  playerName,
  onRelease,
  loading,
}: {
  /** A player is on the block right now. */
  onBlock: boolean;
  playerName: string | null;
  onRelease: () => void;
  loading: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        onClick={() => {
          if (onBlock) {
            setOpen(true);
          } else {
            onRelease();
          }
        }}
        loading={loading}
        data-testid="release-paddle"
      >
        Hand back paddle
      </Button>
      <Dialog
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        title="Hand back your paddle?"
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setOpen(false);
              }}
              data-testid="keep-paddle"
            >
              Keep my paddle
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setOpen(false);
                onRelease();
              }}
              loading={loading}
              data-testid="confirm-release"
            >
              Hand back paddle
            </Button>
          </>
        }
      >
        <p data-testid="release-warning">
          {playerName ?? "A player"} is on the block. Without your paddle you can&apos;t bid until
          you claim it again here.
        </p>
      </Dialog>
    </>
  );
}
