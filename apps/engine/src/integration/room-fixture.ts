import { randomInt } from "node:crypto";

import { createAuction } from "@desiauction/auction";
import { registrationNumber, type AuctionConfig, type CommandAck } from "@desiauction/core";
import {
  auctionEvents,
  auctionOwnerInvites,
  auctions,
  auditLog,
  bids,
  competitions,
  lots,
  newId,
  organizations,
  orgMembers,
  paddleGrants,
  paddles,
  people,
  registrations,
  teams,
} from "@desiauction/db";
import { asc, eq } from "drizzle-orm";

import { db } from "../db.js";
import type { AuctionEngine } from "../engine-core.js";
import { deletePeopleCascading } from "./people-teardown.js";

/**
 * A small real room for the audit 2026-12 drills (outage, dropped connections,
 * abort): one organiser, one owner per team holding a claimed paddle, the
 * players queued, the auction open. Everything goes through the engine's own
 * command path, as in the other suites; `teardown` removes every row it made.
 */
export interface Room {
  orgId: string;
  compId: string;
  auctionId: string;
  organizerId: string;
  ownerIds: string[];
  teamIds: string[];
  regIds: string[];
  lotIds: string[];
  paddleOf: Map<string, string>;
  playerIds: string[];
}

export async function seedRoom(
  engine: AuctionEngine,
  config: AuctionConfig,
  opts: { teams: number; players: number; label: string },
): Promise<Room> {
  const run = String(randomInt(0, 10_000_000)).padStart(7, "0");
  const orgId = newId();
  const compId = newId();
  const organizerId = newId();
  const ownerIds = Array.from({ length: opts.teams }, () => newId());
  const teamIds = Array.from({ length: opts.teams }, () => newId());
  const playerIds = Array.from({ length: opts.players }, () => newId());
  const regIds = playerIds.map(() => newId());
  await db.insert(people).values([
    { id: organizerId, phone: `+9177${run}0`, name: `${opts.label} Organiser` },
    ...ownerIds.map((id, i) => ({
      id,
      phone: `+9178${run.slice(0, 5)}${String(i).padStart(2, "0")}`,
      name: `${opts.label} Owner ${String(i + 1)}`,
    })),
    ...playerIds.map((id, i) => ({
      id,
      phone: `+9179${run.slice(0, 5)}${String(i).padStart(2, "0")}`,
      name: `${opts.label} Player ${String(i + 1)}`,
    })),
  ]);
  await db.insert(organizations).values({
    id: orgId,
    name: `${opts.label} ${run}`,
    slug: `${opts.label.toLowerCase().replace(/[^a-z]+/g, "-")}-${run}`,
    createdBy: organizerId,
  });
  await db.insert(orgMembers).values({ orgId, personId: organizerId });
  await db.insert(competitions).values({
    id: compId,
    orgId,
    sport: "cricket",
    name: `${opts.label} League ${run}`,
    slug: `${opts.label.toLowerCase().replace(/[^a-z]+/g, "-")}-league-${run}`,
    status: "registration_closed",
    createdBy: organizerId,
  });
  await db.insert(teams).values(
    teamIds.map((id, i) => ({
      id,
      orgId,
      competitionId: compId,
      name: `${opts.label} Team ${String(i + 1)}`,
      createdBy: organizerId,
    })),
  );
  await db.insert(registrations).values(
    regIds.map((id, i) => ({
      id,
      orgId,
      competitionId: compId,
      personId: playerIds[i] as string,
      role: "batter" as const,
      status: "approved" as const,
      registrationNumber: registrationNumber(id),
    })),
  );
  const created = await createAuction(
    db,
    { id: compId, orgId, name: `${opts.label} League ${run}` },
    {
      ok: true,
      competitionId: compId,
      pool: regIds.map((registrationId) => ({ registrationId, basePriceBand: null })),
    },
    organizerId,
    config,
  );
  if (!created.ok) {
    throw new Error(`room creation failed: ${created.reason}`);
  }
  const auctionId = created.auctionId;
  const send = (
    type: string,
    actor: string,
    payload: Record<string, unknown>,
    conduct = false,
  ): Promise<CommandAck> =>
    engine.submit({ commandId: newId(), auctionId, type: type as never, actor, conduct, payload });
  for (let i = 0; i < opts.teams; i++) {
    const owner = ownerIds[i] as string;
    const teamId = teamIds[i] as string;
    const invited = await send(
      "InviteOwner",
      organizerId,
      { teamId, tokenHash: `${run}-${String(i)}`, expiresAtMs: Date.now() + 3.6e6 },
      true,
    );
    await send("AcceptOwnerInvite", owner, {
      inviteId: (invited.reason ?? "").replace("invite:", ""),
    });
    await send("GrantPaddle", organizerId, { teamId, personId: owner }, true);
    await send("ClaimPaddle", owner, { teamId });
  }
  await send("QueueLots", organizerId, {}, true);
  const opened = await send("OpenAuction", organizerId, {}, true);
  if (!opened.accepted) {
    throw new Error(`room did not open: ${opened.reason ?? ""}`);
  }
  const paddleOf = new Map<string, string>();
  for (const row of await db
    .select({ id: paddles.id, personId: paddles.personId })
    .from(paddles)
    .where(eq(paddles.auctionId, auctionId))) {
    paddleOf.set(row.personId, row.id);
  }
  const lotIds = (
    await db
      .select({ id: lots.id })
      .from(lots)
      .where(eq(lots.auctionId, auctionId))
      .orderBy(asc(lots.seq))
  ).map((row) => row.id);
  return {
    orgId,
    compId,
    auctionId,
    organizerId,
    ownerIds,
    teamIds,
    regIds,
    lotIds,
    paddleOf,
    playerIds,
  };
}

export async function teardownRoom(room: Room): Promise<void> {
  const { orgId } = room;
  await db.delete(auctionEvents).where(eq(auctionEvents.orgId, orgId));
  await db.delete(bids).where(eq(bids.orgId, orgId));
  await db.delete(lots).where(eq(lots.orgId, orgId));
  await db.delete(paddleGrants).where(eq(paddleGrants.orgId, orgId));
  await db.delete(auctionOwnerInvites).where(eq(auctionOwnerInvites.orgId, orgId));
  await db.delete(paddles).where(eq(paddles.orgId, orgId));
  await db.delete(auctions).where(eq(auctions.orgId, orgId));
  await db.delete(registrations).where(eq(registrations.orgId, orgId));
  await db.delete(teams).where(eq(teams.orgId, orgId));
  await db.delete(competitions).where(eq(competitions.orgId, orgId));
  await db.delete(orgMembers).where(eq(orgMembers.orgId, orgId));
  await db.delete(auditLog).where(eq(auditLog.scopeId, orgId));
  await db.delete(organizations).where(eq(organizations.id, orgId));
  await deletePeopleCascading([room.organizerId, ...room.ownerIds, ...room.playerIds]);
}
