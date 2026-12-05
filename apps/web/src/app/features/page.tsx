import { START_CLUB_LOGIN } from "../../lib/start-intent";
import { ButtonLink } from "@desiauction/ui";
import type { Metadata } from "next";
import type { ReactNode } from "react";

import { env } from "../../env";
import { FEATURE_GROUPS, LANDING } from "../../content/marketing";
import Link from "next/link";

import {
  IconArrowRight,
  IconBroadcast,
  IconCheck,
  IconGavel,
  IconLedger,
  IconRefresh,
  IconShieldCheck,
  IconUsers,
} from "../../components/marketing/icons";
import { slugify } from "../../lib/slug";
import "../content.css";
import "../marketing.css";

export const metadata: Metadata = {
  title: "Features",
  description:
    "Everything DesiAuction does for a tournament: player registration, the live auction on every phone, the money and receipts, and live scoring of every match.",
  alternates: { canonical: `${env.PUBLIC_BASE_URL}/features` },
};

const FOUNDATION_ICONS = [IconShieldCheck, IconLedger, IconRefresh] as const;

/** A distinct glyph per capability card. */
const GROUP_ICONS: Record<string, typeof IconCheck> = {
  Registration: IconUsers,
  "The live auction": IconGavel,
  "Money & records": IconLedger,
  "Live scoring": IconBroadcast,
};

/**
 * Product vignettes: each feature group is SHOWN as the surface it describes,
 * built from the same tokens the product renders with. Decorative (aria-hidden)
 * — the adjacent checklist is the accessible content — and truthful: every
 * frame depicts a surface the certified platform actually has. The desk is a
 * football season's, with football's own role names: the product runs twelve
 * sports, and a cricket-only sample on the page that says so contradicted it.
 */
const VIGNETTES: Record<string, ReactNode> = {
  Registration: (
    <div className="mk-vignette" aria-hidden="true">
      <div className="mk-vignette-bar">
        <i />
        <i />
        <i />
        <span>Registration desk · Football</span>
      </div>
      <div className="mk-vignette-body">
        <div className="mk-vrow">
          <span>
            <strong>K. Patel</strong> · Midfielder
          </span>
          <span className="mk-vpill mk-vpill--ok">Approved</span>
        </div>
        <div className="mk-vrow">
          <span>
            <strong>S. Nair</strong> · Goalkeeper
          </span>
          <span className="mk-vpill mk-vpill--wait">Waitlist</span>
        </div>
        <div className="mk-vrow">
          <span>
            <strong>R. Iyer</strong> · Forward
          </span>
          <span className="mk-vpill mk-vpill--ok">Approved</span>
        </div>
        <div className="mk-vbar">
          <i style={{ width: "72%" }} />
        </div>
      </div>
    </div>
  ),
  "The live auction": (
    <div className="mk-vignette" aria-hidden="true">
      <div className="mk-vignette-bar">
        <i />
        <i />
        <i />
        <span>Live room · Lot 23</span>
      </div>
      <div className="mk-vignette-body">
        <div className="mk-stage-bid" style={{ marginBottom: 0 }}>
          <span>
            <span className="mk-stage-bid-label">Winning bid</span>
            <span className="mk-stage-amount">₹85,000</span>
          </span>
          <span className="mk-stage-sold">SOLD</span>
        </div>
        <div className="mk-vrow">
          <span>
            <strong>Hawks</strong> called
          </span>
          <span className="mk-vmeta">₹80,000</span>
        </div>
        <div className="mk-vrow">
          <span>
            <strong>Strikers</strong> called
          </span>
          <span className="mk-vmeta">₹75,000</span>
        </div>
      </div>
    </div>
  ),
  "Money & records": (
    <div className="mk-vignette" aria-hidden="true">
      <div className="mk-vignette-bar">
        <i />
        <i />
        <i />
        <span>Settlement · receipts</span>
      </div>
      <div className="mk-vignette-body">
        <div className="mk-vrow">
          <span>
            <strong>Receipt R-0042</strong> · UPI
          </span>
          <span className="mk-vpill mk-vpill--ok">Issued</span>
        </div>
        <div className="mk-vrow">
          <span>
            <strong>Collection</strong> · ₹8,500 against dues
          </span>
          <span className="mk-vpill mk-vpill--info">Recorded</span>
        </div>
        {/* Was "Tally export · ledger-verified · Ready" — an illustration of a
            feature that is reachable from no screen, rendered beside four that
            ship. The vignette now shows the verification the workspace really
            performs: an issued document re-derived and matched to its seal. */}
        <div className="mk-vrow">
          <span>
            <strong>Register check</strong> · R-0042 re-derived
          </span>
          <span className="mk-vpill mk-vpill--ok">Matches seal</span>
        </div>
      </div>
    </div>
  ),
  "Trust & governance": (
    <div className="mk-vignette" aria-hidden="true">
      <div className="mk-vignette-bar">
        <i />
        <i />
        <i />
        <span>Audit trail</span>
      </div>
      <div className="mk-vignette-body">
        <div className="mk-vrow">
          <span>
            <strong>settlement.collect</strong> granted
          </span>
          <span className="mk-vpill mk-vpill--info">Grant</span>
        </div>
        <div className="mk-vrow">
          <span>
            <strong>Ledger entry 1042</strong> · append-only
          </span>
          <span className="mk-vpill mk-vpill--ok">Sealed</span>
        </div>
        <div className="mk-vrow">
          <span>
            <strong>Sign-in</strong> · passkey
          </span>
          <span className="mk-vpill mk-vpill--ok">Verified</span>
        </div>
      </div>
    </div>
  ),
};

/**
 * PX-10 — the feature overview / product capabilities page (CTO §3). A durable
 * URL for the capability list the landing anchors at #features. Every item is a
 * capability the certified platform actually has. Public, no auth. The
 * presentation is a showcase: alternating capability rows, each shown as the
 * surface it describes.
 */
export default function FeaturesPage() {
  // "Trust & governance" is not a bento card: the trust band below states the
  // same guarantees, and the page used to say them twice in a row.
  const groups = FEATURE_GROUPS.filter((group) => group.title !== "Trust & governance");
  return (
    // ONE surface family for the whole page — floodlight, like the landing.
    // It used to flip dark → cream → dark → dark footer, and read as two sites.
    <main className="mk mk-features-page" data-theme="floodlight">
      <section className="mk-hero mk-features-hero">
        <div className="mk-container mk-center">
          <div className="mk-hero-copy" style={{ maxWidth: 720, margin: "0 auto" }}>
            <p className="mk-kicker" style={{ justifyContent: "center" }}>
              The full platform
            </p>
            <h1 className="mk-h1" style={{ fontSize: "clamp(2.25rem, 5vw, 64px)" }}>
              Everything a tournament needs
            </h1>
            <p className="mk-lead" style={{ marginLeft: "auto", marginRight: "auto" }}>
              {LANDING.hero.sub}
            </p>
          </div>
        </div>
      </section>

      <section className="mk-band mk-features-band" aria-label="What it does">
        <div className="mk-container">
          {/* A bento, not four zig-zag rows: each capability is a card with its
              surface inside it. The live auction — the night itself — takes
              the tall tile. */}
          <div className="mk-fbento da-stagger">
            {groups.map((group, index) => {
              const headingId = `feature-${slugify(group.title)}`;
              const Icon = GROUP_ICONS[group.title] ?? IconCheck;
              return (
                <section
                  key={group.title}
                  className="mk-fcard"
                  data-feature={index === 1 ? "lead" : undefined}
                  aria-labelledby={headingId}
                >
                  <div className="mk-fcard-head">
                    <span className="mk-fcard-tile" aria-hidden>
                      <Icon weight="duotone" />
                    </span>
                    <h2 id={headingId}>{group.title}</h2>
                  </div>
                  {/* Live scoring has no vignette yet: no empty frame. */}
                  {VIGNETTES[group.title] !== undefined ? (
                    <div className="mk-fcard-visual">{VIGNETTES[group.title]}</div>
                  ) : null}
                  <ul className="mk-checklist">
                    {group.features.map((feature) => (
                      <li key={feature}>
                        <IconCheck size={20} />
                        {feature}
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        </div>
      </section>

      <section className="mk-band mk-features-trust" aria-labelledby="features-foundation">
        <div className="mk-container">
          <div className="mk-band-head mk-band-head--center mk-center">
            <p className="mk-kicker">Why you can trust it</p>
            <h2 id="features-foundation" className="mk-h2">
              {LANDING.foundation.h2}
            </h2>
          </div>
          <div className="mk-cards da-stagger">
            {LANDING.foundation.cards.map((card, index) => {
              const Icon = FOUNDATION_ICONS[index] ?? IconCheck;
              return (
                <div key={card.title} className="mk-card">
                  <span className="mk-icon-tile" aria-hidden>
                    <Icon weight="duotone" />
                  </span>
                  <h3>{card.title}</h3>
                  <p>{card.body}</p>
                </div>
              );
            })}
          </div>
          <p className="mk-features-more">
            <Link href="/security">
              How sign-in, access and your data are protected <IconArrowRight size={16} />
            </Link>
          </p>
          <div className="mk-cta-actions mk-cta-actions--closing">
            <ButtonLink href={START_CLUB_LOGIN} variant="primary" size="lg">
              Start your auction
            </ButtonLink>
            <ButtonLink href="/pricing" variant="secondary" size="lg">
              See pricing
            </ButtonLink>
          </div>
        </div>
      </section>
    </main>
  );
}
