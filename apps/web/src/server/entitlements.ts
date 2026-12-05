import { isTier } from "@desiauction/core";

export type Feature = "captain_brief" | "overlay_sponsor";
export function can(entity: { tier: string }, feature: Feature): boolean {
  return feature !== "captain_brief" || entity.tier === "pro" || entity.tier === "association";
}

/**
 * Whether a poster's footer carries the `desiauction.in` address line (when no
 * sponsor is set). The DesiAuction mark itself is on every poster; a paid pass
 * only drops the address. An unreadable tier falls back to `free`, the branded
 * behaviour — failing the other way would let one bad row strip the address.
 */
export function posterShowsAddress(tier: string | null | undefined): boolean {
  return typeof tier === "string" && isTier(tier) ? tier === "free" : true;
}
