"use client";

import { graphemeCount } from "@desiauction/core/initials";
import { TeamShield, useTeamBadge } from "@desiauction/ui";

import { CrestImage } from "../../../../components/team/crest-image";
import { teamInitials } from "../../../../lib/team-initials";
import "./team-crest.css";

/**
 * A team's tile: its uploaded crest, or its initials on a wash of its own
 * colour (the overview's team rows use the same formula). Always decorative —
 * the team's name is printed beside it.
 */
export { teamInitials };

export function TeamCrest({
  name,
  short,
  color,
  logoUrl,
  size = "md",
}: {
  name: string;
  short?: string | null;
  color: string | null;
  logoUrl?: string | null;
  size?: "md" | "lg" | "xl";
}) {
  const initials = teamInitials(name, short);
  const showLogo = logoUrl !== undefined && logoUrl !== null && logoUrl !== "";
  const px = size === "xl" ? 64 : size === "lg" ? 48 : 32;
  const badge = useTeamBadge();
  if (!showLogo && badge === "shield") {
    // 0111: the season's default team logo, in the tile's own box.
    return <TeamShield initials={initials} color={color} size={px} />;
  }
  return (
    <span
      className="st-crest"
      data-size={size === "md" ? undefined : size}
      data-logo={showLogo ? "true" : undefined}
      // A four-letter short name ("PBKS") is printed whole, a size down (QA-N1).
      data-long={graphemeCount(initials) >= 4 ? "true" : undefined}
      style={color !== null ? { ["--team" as string]: color } : undefined}
      aria-hidden
    >
      {showLogo ? (
        <CrestImage src={logoUrl} width={px} height={px} loading="lazy" fallback={initials} />
      ) : (
        initials
      )}
    </span>
  );
}
