import type { Block } from "./blocks";
import { LEGAL_IDENTITY, legalIdentityPublished } from "./company";

/**
 * PX-10 Legal Centre.
 *
 * Structure ships as written; the words are the PX-1 05 §9 skeletons, which the
 * content guide marks "founder/legal to ratify". These are therefore HONEST
 * BETA DRAFTS — each carries a version and effective date, and the Legal Centre
 * says plainly that the documents are beta drafts pending legal review. PX-10
 * exposes supplied legal content and interprets nothing. The site is live, so
 * the privacy policy now names its service providers (audit F1, Dec 2026).
 *
 * KEEP THE PRIVACY AND RETENTION TEXT IN STEP WITH THE CODE: a change that
 * alters what is collected, published or kept updates this file in the same
 * pull request (.github/pull_request_template.md says so too).
 */

export interface LegalVersion {
  readonly version: string;
  readonly date: string;
  readonly note: string;
}

export interface LegalDocument {
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly effective: string;
  readonly versions: readonly LegalVersion[];
  readonly blocks: readonly Block[];
}

const BETA_DRAFT: LegalVersion = {
  version: "0.1 (beta draft)",
  date: "16 Jul 2026",
  note: "Initial beta draft. Structure is final; wording is under legal review and may change before general availability.",
};

/**
 * The second beta draft of the privacy and retention documents (2026-09-18).
 *
 * Both changed in substance, so both say so rather than keep the July date:
 * they now describe the product-news sign-up (which collected addresses no
 * policy mentioned), the in-product account-deletion request, and exactly what
 * survives an erasure. A changed promise under an unchanged version is how a
 * reader is told nothing moved when it did.
 */
const BETA_DRAFT_2: LegalVersion = {
  version: "0.2 (beta draft)",
  date: "18 Sep 2026",
  note: "Adds the product-news sign-up and its retention, account deletion from the Account page, and what is kept after deletion. Still under legal review.",
};

/**
 * The third beta draft of the privacy and retention documents (audit F1,
 * December 2026). The policy had drifted from the product: it listed three
 * kinds of data where the schema holds a dozen, said a photo is public only if
 * the player uploaded it (an organizer's upload is published too, for a
 * confirmed adult), named no service provider although the site is live, said
 * nothing about children, and gave retention periods for two kinds of data out
 * of many. Every sentence added here was checked against the code that does it;
 * where nothing in the code sets a period, the page says so instead of making
 * one up. The date is the day the text was rewritten: set it to the day it is
 * published.
 */
const BETA_DRAFT_3: LegalVersion = {
  version: "0.3 (beta draft)",
  date: "5 Dec 2026",
  note: "Lists every kind of personal data we keep and every service provider, describes photos added by organizers and how under-18s are handled, and gives a retention period for each kind of data. Still under legal review.",
};

const DRAFT_NOTICE: Block = {
  kind: "callout",
  tone: "warning",
  text: "This is a beta draft. DesiAuction is in beta; this document's wording is under legal review and may change before general availability. We will publish a new version here, with its date, whenever it does.",
};

/**
 * WHO IS OFFERING THESE DOCUMENTS.
 *
 * Eight legal documents named no legal entity, no address and no grievance
 * officer — the three things an India-facing platform is actually required to
 * publish (see `company.ts` for the rules). Rather than a blank or a guess, the
 * identity renders whatever is set and says plainly what is not, so the gap is
 * visible on the page instead of only in a backlog. `preflight:production`
 * refuses a deploy while anything required is still missing.
 */
function identityBlocks(): readonly Block[] {
  const id = LEGAL_IDENTITY;
  if (!legalIdentityPublished()) {
    return [
      {
        kind: "callout",
        tone: "warning",
        text: "DesiAuction is in beta and its operating entity's registered details are not published here yet. Until they are, every question — legal, privacy or a complaint — goes to the addresses on this page, and we answer them ourselves. If you need our registered details before you can proceed, write to us and we will send them to you.",
      },
    ];
  }
  const items: { term: string; def: string }[] = [
    { term: "Operator", def: id.legalName ?? "" },
    ...(id.registrationNumber !== null
      ? [{ term: "Registration", def: id.registrationNumber }]
      : []),
    { term: "Registered address", def: id.registeredAddress ?? "" },
    ...(id.gstin !== null ? [{ term: "GSTIN", def: id.gstin }] : []),
    {
      term: "Grievance Officer",
      def: `${id.grievanceOfficerName ?? ""}, ${id.grievanceOfficerEmail ?? ""}${
        id.grievanceOfficerPhone !== null ? `, ${id.grievanceOfficerPhone}` : ""
      }`,
    },
  ];
  return [{ kind: "definitions", items }];
}

export const LEGAL_DOCUMENTS: readonly LegalDocument[] = [
  {
    slug: "terms",
    title: "Terms of Service",
    summary:
      "The agreement between you and DesiAuction for using the platform: your account, what organizers are responsible for, acceptable use, beta and governing law.",
    effective: "16 Jul 2026",
    versions: [BETA_DRAFT],
    blocks: [
      DRAFT_NOTICE,
      { kind: "heading", level: 2, text: "The service" },
      {
        kind: "paragraph",
        text: "DesiAuction is a platform for running tournament player auctions: registration, a live auction, and the settlement and records that follow. We provide the software and the record-keeping; we do not run your tournament or handle your money for you.",
      },
      { kind: "heading", level: 2, text: "Your account" },
      {
        kind: "paragraph",
        // Email sign-in shipped (and is the default method), so an account is no
        // longer only a phone number. Legal should review this wording before
        // the next published revision of the Terms.
        text: "An account is a verified email address or Indian mobile number. You are responsible for activity under it and for keeping access to it. Do not share your sign-in codes with anyone.",
      },
      { kind: "heading", level: 2, text: "Organizer responsibilities" },
      {
        kind: "paragraph",
        text: "If you organize a tournament, you run the money — collecting payments and issuing what you owe your participants. DesiAuction records these events faithfully and immutably, but the underlying obligations, collections and refunds are between you and your participants.",
      },
      { kind: "heading", level: 2, text: "Acceptable use" },
      {
        kind: "paragraph",
        text: "Live scores are for following matches. Using them for betting or resale is not allowed.",
      },
      {
        kind: "list",
        items: [
          { text: "Use the platform only for genuine tournaments and their participants." },
          { text: "Do not attempt to access data or capabilities you have not been granted." },
          { text: "Do not disrupt the service or the auctions of others." },
        ],
      },
      { kind: "heading", level: 2, text: "Beta" },
      {
        kind: "paragraph",
        text: "During beta, the service is provided free of charge and with full features. Your data remains yours and portable. Tournaments started during beta remain free even after paid plans launch.",
      },
      { kind: "heading", level: 2, text: "Liability" },
      {
        kind: "paragraph",
        text: "The platform is provided as-is during beta. To the extent permitted by law, our liability for any claim arising from your use of the service is limited to the amount you paid us for it — which, during beta, is nil.",
      },
      { kind: "heading", level: 2, text: "Governing law" },
      {
        kind: "paragraph",
        // Jaipur, not Mumbai (founder decision, 2026-08-26). The operator is
        // Eventztree Private Limited, registered at Jaipur, Rajasthan — a forum
        // clause naming a city the company has no presence in is the first
        // thing a defendant attacks, and it disagreed with the identity this
        // same Legal Centre publishes. The two now say the same thing.
        text: "These terms are governed by the laws of India. Any dispute is subject to the exclusive jurisdiction of the courts of Jaipur, Rajasthan.",
      },
    ],
  },
  {
    slug: "privacy",
    title: "Privacy Policy",
    summary:
      "What we store and why, what becomes public, who processes it, how long we keep it, and your rights over your data.",
    effective: "5 Dec 2026",
    versions: [BETA_DRAFT_3, BETA_DRAFT_2, BETA_DRAFT],
    blocks: [
      DRAFT_NOTICE,
      // Was three lines (mobile number and name, registration details,
      // auction and settlement records). Each line below is a column or table
      // in packages/db/src/schema.ts; keep the two in step (PR template).
      { kind: "heading", level: 2, text: "What we store" },
      {
        kind: "list",
        items: [
          {
            text: "Your account: your name, the email address and the Indian mobile number on your account (either or both), the language you want messages in, and any passkeys you add, with the device names you give them.",
          },
          {
            text: "Sign-in and security records: the one-time codes we send you (kept only in a form that cannot be read back) and the network address each was asked from, the sessions you are signed in on and the browser each is on, and a history of changes to your account's security.",
          },
          {
            text: "Your player profile, if you fill it in: date of birth, gender (or that you prefer not to say, or your own words for it), city, preferred jersey name and number, your playing role and styles in each sport, and any earlier playing record you choose to add, with a screenshot of it if you attach one.",
          },
          {
            text: "What you submit when you register for a season — your playing role and styles and your date of birth — and what the organizer records about your entry: its status, your team, the entry fee, the payment reference you gave, their notes, and any details they type in or import from their own list, such as father's name, jersey and kit sizes. An organizer can also add a player to a season themselves, by name or by mobile number.",
          },
          {
            text: "A mobile number you give on a registration rather than on your account is kept with that registration, for its organizer to reach you, and is not verified.",
          },
          {
            text: "For a player under 18 who registers, the name of the parent or guardian who consented and the exact wording they agreed to.",
          },
          {
            text: "Your photo, whether you added it or an organizer added it for you, a record of who added it and how consent was given, and whether the organizer has confirmed you are 18 or older.",
          },
          {
            text: "Auction, match and money records for tournaments you take part in: paddles, bids, sales and prices; scores and player statistics entered by a match's scorers; and settlement records and receipts.",
          },
          {
            text: "What you agreed to and when — for example, to receive messages on WhatsApp — with the network address and browser the agreement came from.",
          },
          {
            text: "Copies of the emails and WhatsApp messages we send you, and any message you send to our WhatsApp number (such as STOP).",
          },
          {
            text: "If you turn on notifications in your browser, the address your browser gives us for delivering them.",
          },
          {
            text: "A do-not-send list: an email address or mobile number we must not message — because its owner sent STOP, the address bounced or marked our email as spam, or someone asked us — with the reason.",
          },
          {
            text: "What you send us: problem reports (with a screenshot and a reply address if you add them), reviews you write when we ask how a season went, demo requests and product-news sign-ups (both described below).",
          },
        ],
      },
      { kind: "heading", level: 2, text: "Why we store it" },
      {
        kind: "paragraph",
        text: "To run your tournaments: to sign you in, to place you in seasons, to conduct auctions and record matches, to send you the messages you have asked for, and to keep an accurate record of the money that cannot be disputed. We do not sell your data to anyone, ever.",
      },
      // This policy disclosed NONE of the publication that actually happens: a
      // published season renders a public player pool, and every approved
      // player gets a link-shareable profile page with a preview card. A
      // privacy policy that omits the one place personal data becomes public is
      // the wrong document to be silent in.
      { kind: "heading", level: 2, text: "What becomes public" },
      // This sentence was FALSE when it was written. A season was also published
      // by `status = 'registration_open'` — an operational click with no publish
      // dialog — so nineteen seasons their organizers had marked private were
      // serving complete rosters. The gate is now visibility and nothing else
      // (server/competition/public.ts), which is what makes the first sentence
      // below true; the code change landed first, deliberately, so the policy
      // was never the thing out in front. The rest names every surface, because
      // "the season's page" was not the whole disclosure either — the profile
      // pages, the preview cards and a bulk export were all part of it.
      {
        kind: "paragraph",
        text: "A season is private until its organizer publishes it. Publishing is a single, deliberate decision they make on the season itself — nothing else does it, and opening registration does not. Until they publish, none of the pages below exist for anyone outside the organizing team, and the season's address returns the same not-found page as an address that was never created.",
      },
      {
        kind: "paragraph",
        // The photo clause was "their photo if they uploaded one". An
        // organizer's upload or bulk photo import is published too
        // (server/media/actions.ts records it as organizer attestation), once
        // the player is a confirmed adult (core mayPublishPhoto; public.ts).
        text: "When they publish, these become readable by anyone with the link, with no account and no sign-in: the season's own page, listing the approved player pool, the teams and their squads with the price each player was bought for, and any fixtures published; a page for each team; a page of their own for each approved player, carrying their name, registration number, playing role, age where a date of birth was given, playing styles where given, which team signed them and for how much, and a photo if the player or the organizer added one and the player is a confirmed adult; a preview card generated for each of those pages, so a name and a playing role travel with the link into a messaging app; the live auction, the venue board and the broadcast overlay while the auction is running; and the page of each match, with its live score, scorecard and the players who took part.",
      },
      {
        // public-page.ts pageGate: a `/m/[shareToken]` address skips the
        // season-visibility check.
        kind: "paragraph",
        text: "Each match also has a share link of its own. Anyone who has that link can follow the match — its score and the names of the players who took part — without signing in, even when the season is not published.",
      },
      {
        // server/reviews/voices.ts: published, quotable, signed reviews only.
        kind: "paragraph",
        text: "If you write us a review and agree that we may quote it, we may show it on our home page with the name you signed it with, once we have checked it.",
      },
      {
        kind: "paragraph",
        text: "A confirmed adult means a date of birth showing the player is 18 or older or, where no date of birth was given, the organizer has confirmed that the player is 18 or older. Without either, no photo is shown on any public page; the organizing team still sees it on their own screens.",
      },
      {
        // Was: "Player pages are marked not to be indexed by search engines,
        // so they do not turn up in web searches". True of player pages only:
        // the season page (c/[slug]/page.tsx) is indexable and lists every
        // approved name, and team pages are when the organizer lists squads.
        kind: "paragraph",
        text: "Player pages are marked not to be indexed by search engines. The season's page is not: it can appear in web search results, and the names in its player pool and squads with it. Team pages can too, when the organizer chooses to list squads publicly. Nobody can download the player pool as a file from a public page. Organizers can export the registrations for their own season, and every export is recorded against the person who took it.",
      },
      {
        kind: "paragraph",
        text: "Your mobile number is never published, on any page, whether or not a season is published. Publication is the organizer's decision on their tournament, so tell them before they publish if you do not want your details public — but you do not have to rely on that: withdrawing your registration, from the season's registration page, removes you from the player pool and takes your player page and its preview card down with it.",
      },
      /*
       * CHILDREN (DPDP Act 2023 s.9). The policy said nothing, although the
       * product collects a guardian's consent and hides a child's age and
       * photo. What is described is what the code does: register-flow.tsx
       * (guardian name + consent wording, stored on the consent record),
       * public-name.ts (initials for a known under-18), core mayPublishPhoto
       * (no photo without a known adult age or the organizer's confirmation).
       * A player with NO date of birth is not known to be a child and keeps
       * their full name (verification addendum to CONT-01) — say so, rather
       * than promise initials for everyone.
       */
      { kind: "heading", level: 2, text: "Children" },
      {
        kind: "paragraph",
        text: "A player under 18 can register only with a parent's or legal guardian's consent: the registration asks for the guardian's name and their agreement, and we keep both with the wording they agreed to. On public pages, a player whose date of birth shows they are under 18 appears by their initials only, with no age and no photo, wherever their name would appear — the season, team, player and match pages, and the preview cards.",
      },
      {
        kind: "paragraph",
        text: "When an organizer adds a player without a date of birth, we cannot tell their age. Their name is shown in full, but no photo of them is published unless the organizer confirms they are 18 or older. If you are a parent and your child is listed in a way you do not want, ask the organizer, or write to us at the contact below.",
      },
      // Was: "hosting, SMS delivery for sign-in codes, and error monitoring.
      // Each is named ... in the version of this policy published at launch."
      // The site is live, so they are named now. Integrations in code:
      // env.ts (EMAIL_PROVIDER ses/resend/zeptomail, WHATSAPP_*, SENTRY_DSN,
      // GOOGLE_PICKER_*, WEB_PUSH_*, MEDIA_STORAGE), hosting and backups per
      // docs/operations (DEPLOYMENT.md, PRODUCTION_CHECKLIST.md).
      { kind: "heading", level: 2, text: "Who processes it" },
      {
        kind: "paragraph",
        text: "We use these service providers to run the platform, and share with each only what it needs to do its job:",
      },
      {
        kind: "definitions",
        items: [
          {
            term: "Hostinger",
            def: "Our server, in Mumbai, India. It runs DesiAuction and holds the database and photos.",
          },
          {
            term: "Amazon Web Services",
            def: "Backup copies of the database and photos, kept away from our server so they survive its loss.",
          },
          {
            term: "Zoho",
            def: "Delivers the emails we send you (ZeptoMail), and holds the mail you send to our addresses (Zoho Mail). We can also send email through Amazon Web Services (Amazon SES) or Resend; if we change provider, this list changes with it.",
          },
          {
            term: "Meta (WhatsApp)",
            def: "Delivers WhatsApp messages to people who have agreed to receive them, delivers sign-in codes when you sign in with a mobile number, and passes us the replies sent to our WhatsApp number.",
          },
          {
            term: "Sentry",
            def: "Error reports when something on our side breaks, so we can fix it. Mobile numbers and similar details are removed from a report before it is sent.",
          },
          {
            term: "Google",
            def: "Only if an organizer brings in players' photos from Google Drive: their browser fetches the photos they pick straight from Google, under their own Google account.",
          },
          {
            term: "Your browser's push service",
            def: "If you turn on notifications, they reach you through the push service of your browser's maker (such as Google, Apple or Mozilla), encrypted so that service cannot read them.",
          },
        ],
      },
      {
        kind: "paragraph",
        text: "We do not take payments today: organizers record the cash, UPI and bank payments made to them, and no payment company receives your data from us. If we switch on online payments, they will go through Razorpay, and this list will name it first. We do not send SMS messages today; if we do, they will go through MSG91, and this list will name it first.",
      },
      // DEMO-1 added a collection point that has nothing to do with having an
      // account: a public form that takes a name and a mobile number from
      // somebody who may never sign up. A policy that describes only what it
      // gathers from users would be silent about the one group who never
      // became users, which is exactly the group with least recourse.
      { kind: "heading", level: 2, text: "If you ask us for a demo" },
      {
        kind: "paragraph",
        text: "You can ask for a demonstration without creating an account. When you do, we keep what you type on that form — your name, your mobile number, the name of your tournament, its rough size, when your auction is if you tell us, an email address if you give one, and anything you write in the notes — together with the time you asked and the address you asked from.",
      },
      {
        kind: "paragraph",
        text: "We use it to arrange and hold that one conversation, and for nothing else. It is not added to any mailing list, it is not used to advertise to you, and it is not shared or sold. If you book a time, we send you a confirmation and up to two reminders about that booking; you can cancel it at any point from the link in those messages, and canceling stops the reminders.",
      },
      // The footer's product-news sign-up collected addresses that no policy
      // mentioned. Stated here with the same honesty as the demo form above.
      { kind: "heading", level: 2, text: "If you sign up for product news" },
      {
        kind: "paragraph",
        text: "The sign-up in our site footer keeps your email address, the time you signed up, and the network address you signed up from. We use the address only to tell you about DesiAuction itself. It is not shared or sold. The network address is used only to stop the form being abused, and is deleted after ninety days. Your email address is deleted twenty-four months after you signed up, or at once if you unsubscribe at /newsletter/unsubscribe.",
      },
      { kind: "heading", level: 2, text: "Retention and deletion" },
      {
        kind: "paragraph",
        text: "Financial ledgers are immutable and retained as a matter of record. You may request deletion of your account; where records must be retained, your personal identifiers are anonymized rather than the record destroyed. Our Data Retention policy says how long each kind of data is kept.",
      },
      // The policy described deletion and nothing else. The Digital Personal
      // Data Protection Act 2023 gives a Data Principal four rights and a
      // platform is expected to say what they are and how to use them — a
      // policy that mentions only the one right we happened to build is not a
      // rights section, it is a feature list.
      { kind: "heading", level: 2, text: "Your rights over your data" },
      {
        kind: "paragraph",
        text: "Under India's Digital Personal Data Protection Act, 2023 you have rights over the personal data we hold about you. You can use any of them by writing to the contact below; we will not ask you to explain why.",
      },
      {
        kind: "list",
        items: [
          {
            text: "Know what we hold. A summary of your personal data, what we do with it, and who else we have shared it with.",
          },
          {
            text: "Correct it. Have anything inaccurate corrected, anything incomplete completed, and anything out of date updated.",
          },
          {
            text: "Erase it. Have your personal data deleted where we are not required to keep it. Financial ledgers are immutable and stay as a record; where that applies we anonymize your identifiers rather than destroy the entry.",
          },
          {
            text: "Nominate someone. Name a person to exercise these rights on your behalf if you die or become unable to.",
          },
          {
            text: "Complain. Raise a grievance with us first, and take it to the Data Protection Board of India if we have not resolved it.",
          },
        ],
      },
      {
        kind: "paragraph",
        text: "We answer a rights request within thirty days. If we need longer, or we cannot do what you asked, we tell you why within that time rather than letting it lapse in silence.",
      },
      { kind: "heading", level: 2, text: "Contact" },
      {
        kind: "paragraph",
        text: "Questions about your data, a rights request, or a complaint about how we have handled either — email {0}. If you are not satisfied with our answer, our grievance process and the Grievance Officer's details are in the Grievance Redressal document, and you may escalate to the Data Protection Board of India.",
        links: [{ text: "privacy@desiauction.in", href: "mailto:privacy@desiauction.in" }],
      },
      { kind: "heading", level: 2, text: "Who we are" },
      ...identityBlocks(),
    ],
  },
  {
    slug: "refunds",
    title: "Refund Policy",
    summary:
      "When a tournament pass is refundable: in full until your auction goes live, always if a fault on our side stops it, and nothing to refund during beta.",
    effective: "16 Jul 2026",
    versions: [BETA_DRAFT],
    blocks: [
      DRAFT_NOTICE,
      {
        kind: "callout",
        tone: "info",
        text: "During beta, everything is free, so there is nothing to refund. This policy governs paid passes once they launch.",
      },
      { kind: "heading", level: 2, text: "Full refund until your auction goes live" },
      {
        kind: "paragraph",
        text: "You buy a pass per tournament. You can request a full refund at any time up until your auction goes live. Once the auction goes live, the pass is consumed and is not refundable — you have used the thing you paid for.",
      },
      { kind: "heading", level: 2, text: "Platform-fault abandonment" },
      {
        kind: "paragraph",
        text: "If an auction has to be abandoned because of a fault on our side, we refund the pass — always, regardless of timing.",
      },
      { kind: "heading", level: 2, text: "Your data is never held hostage" },
      {
        kind: "paragraph",
        // "readable and exportable" promised a general exporter that no screen
        // reaches (grep: exportRun / requestExport / buildExportArtifact /
        // ExportKind have zero non-test hits in apps/web/src). What downloads
        // today is the squad CSV and the fixtures CSV. The load-bearing promise
        // — we do not withhold your data over money — is unchanged and true.
        text: "Whatever happens with a pass, your records stay readable, and squads and fixtures download as CSV. We never withhold your data to pressure a payment.",
      },
    ],
  },
  {
    slug: "code-of-conduct",
    title: "Code of Conduct",
    summary:
      "What we expect from everyone on the platform, what we do not tolerate, and how to report behavior that crosses the line.",
    effective: "16 Jul 2026",
    versions: [BETA_DRAFT],
    blocks: [
      DRAFT_NOTICE,
      {
        kind: "paragraph",
        text: "DesiAuction hosts community tournaments. Auction night should feel like an occasion for everyone in the room. We ask everyone to keep it that way.",
      },
      { kind: "heading", level: 2, text: "We expect" },
      {
        kind: "list",
        items: [
          {
            text: "Respect for every player, owner, organizer and spectator, on and off the platform.",
          },
          {
            text: "Honest conduct: real registrations, genuine bids, and money recorded truthfully.",
          },
          { text: "Care with the data and access you are trusted with." },
        ],
      },
      { kind: "heading", level: 2, text: "We do not tolerate" },
      {
        kind: "list",
        items: [
          { text: "Harassment, discrimination, or abuse of any participant." },
          {
            text: "Attempts to rig an auction, falsify records, or access what you have not been granted.",
          },
          { text: "Using the platform for anything other than genuine tournaments." },
        ],
      },
      { kind: "heading", level: 2, text: "Reporting" },
      {
        kind: "paragraph",
        text: "If someone crosses these lines, tell us at conduct@desiauction.in. We take reports seriously and act on them.",
      },
    ],
  },
  {
    slug: "cookies",
    title: "Cookie Policy",
    summary:
      "The small amount of browser storage DesiAuction uses — two sign-in cookies and on-device preferences — what each is for, and the trackers we never use.",
    effective: "16 Jul 2026",
    versions: [BETA_DRAFT],
    blocks: [
      DRAFT_NOTICE,
      {
        kind: "paragraph",
        text: "DesiAuction uses browser storage sparingly, and only to make the product work — not to track you across the web.",
      },
      { kind: "heading", level: 2, text: "What we use" },
      {
        kind: "definitions",
        items: [
          {
            term: "Session cookie",
            def: "Keeps you signed in after you enter your code. Without it, you would have to sign in on every page.",
          },
          {
            term: "Returning-visitor cookie",
            def: "Set when you sign in and kept for a year, so the sign-in page can greet you as a returning visitor and show the quickest way back in. It holds no personal details, only the fact that this browser has signed in before.",
          },
          {
            term: "Local preferences",
            def: "Small bits of on-device memory — such as when you last visited your inbox — so the product can show you what's new. These never leave your device.",
          },
        ],
      },
      { kind: "heading", level: 2, text: "What we don't use" },
      {
        kind: "paragraph",
        text: "No advertising cookies, no cross-site trackers, no third-party marketing pixels. We do not sell or share browsing data.",
      },
    ],
  },
  {
    slug: "data-retention",
    title: "Data Retention",
    summary:
      "How long DesiAuction keeps each kind of personal data, what is deleted automatically and when, and what happens to your data when you delete your account.",
    effective: "5 Dec 2026",
    versions: [BETA_DRAFT_3, BETA_DRAFT_2, BETA_DRAFT],
    blocks: [
      DRAFT_NOTICE,
      { kind: "heading", level: 2, text: "Immutable records" },
      {
        kind: "paragraph",
        text: "Auction ledgers and financial records are immutable by design and retained as a permanent record of what happened. This is what makes an auction's result beyond dispute and the books trustworthy — the record cannot be quietly changed or erased.",
      },
      /*
       * EVERY PERIOD BELOW IS ONE THE CODE ENFORCES — cite it when you change
       * one. Sign-in codes and review-report addresses: one day
       * (server/support/report-retention.ts SECURITY_RECORD_RETENTION_MS).
       * Sessions: 30 days idle, 90 days at most (server/auth/sessions.ts);
       * nothing deletes an expired session row before account deletion.
       * Message copies: words 30 days, record one year (report-retention.ts
       * OUTBOX_*). WhatsApp inbound: 90 days (WHATSAPP_INBOUND_RETENTION_MS).
       * Problem reports: screenshot and address 90 days, report 24 months
       * (SCREENSHOT_/REPORT_*). Push addresses: deleted when switched off or
       * refused by the browser (server/messaging/push.ts). The scheduled
       * /api/jobs/feedback run is what applies them.
       *
       * Where NOTHING enforces a period (account, profile, registrations,
       * photos, dates of birth, match records, do-not-send list), the page
       * says so in plain words rather than inventing a number. A number there
       * is a founder decision, and then a job that enforces it.
       */
      { kind: "heading", level: 2, text: "How long each kind of data is kept" },
      {
        kind: "definitions",
        items: [
          {
            term: "Sign-in and verification codes",
            def: "Deleted one day after they are sent, with the network address they were asked from.",
          },
          {
            term: "Sessions",
            def: "A session stops working after 30 days without use, and after 90 days in any case. The record that it existed, with the browser it was on, is kept until your account is deleted.",
          },
          {
            term: "Copies of messages we send you",
            def: "The words of an email or WhatsApp message are removed 30 days after it was sent. The record that it was sent, without its words, is deleted after a year.",
          },
          {
            term: "Messages you send to our WhatsApp number",
            def: "Deleted after 90 days. If the message changed what you agreed to (such as STOP), that change is kept as a consent record, below.",
          },
          {
            term: "Problem reports",
            def: "A screenshot is deleted after 90 days, and so is the network address the report came from. The report itself is deleted after 24 months.",
          },
          {
            term: "Reports about a review",
            def: "The network address the report came from is deleted after one day.",
          },
          {
            term: "Browser notification addresses",
            def: "Deleted when you turn notifications off on that device, or when your browser tells us it no longer accepts them.",
          },
          {
            term: "Your account, player profile and registrations",
            def: "No fixed period: kept until you delete your account or ask us to delete them. This includes your date of birth and your photo. A season's registrations are not deleted when the season ends. Withdrawing from a season takes you off its public pages, but the registration stays with the season's records. When your account is deleted, the personal details on each registration are emptied, but the entry itself — its role, status, team and fee — stays in the season's records.",
          },
          {
            term: "Photos",
            def: "Kept until you or the organizer remove the photo, which deletes the file, or until your account is deleted.",
          },
          {
            term: "Match scores and statistics",
            def: "No fixed period: they are part of the season's record, like the auction.",
          },
          {
            term: "Consent records and security history",
            def: "Kept permanently, as described under Account deletion below. For a player under 18, the consent record includes the guardian's name and the wording they agreed to.",
          },
          {
            // suppressions: lifted, never deleted; erasure.ts does not touch it.
            term: "Do-not-send list",
            def: "No fixed period, and kept after your account is deleted, so that an address or number that asked us to stop is never messaged again.",
          },
        ],
      },
      { kind: "heading", level: 2, text: "Demo requests" },
      {
        kind: "paragraph",
        text: "If you asked for a demonstration without opening an account, we keep that request for twenty-four months and then delete it. The network address it was sent from is kept for ninety days — it exists only to stop the form being abused — and is deleted after that whether or not the request itself is still held. Ask us sooner and we will delete it sooner; there is no record here we are required to keep.",
      },
      { kind: "heading", level: 2, text: "Product-news sign-ups" },
      {
        kind: "paragraph",
        text: "An email address given in our site footer is kept for twenty-four months and then deleted automatically. The network address it came from is kept for ninety days, only to stop the form being abused. You can remove your address sooner at /newsletter/unsubscribe.",
      },
      { kind: "heading", level: 2, text: "Account deletion" },
      {
        kind: "paragraph",
        text: "You may request deletion of your account from your Account page, or by writing to us. Where your data appears only in your own profile, we delete it. Where it appears in a shared, immutable record — an auction you bid in, a receipt issued to you — we anonymize your personal identifiers rather than destroy the record, so the tournament's history stays intact for everyone else in it.",
      },
      {
        kind: "paragraph",
        text: "Two records are kept after deletion, linked only to an anonymous identifier: the record of what you consented to and when, with your withdrawal added, because it is our evidence of having asked; and your account's security history, which cannot be edited by anyone once written. Neither holds your number or email address. The security history does keep the names you gave your devices when you added passkeys (such as \u201cmy iPhone\u201d), as they were written at the time.",
      },
      { kind: "heading", level: 2, text: "How to ask" },
      {
        kind: "paragraph",
        // Was "from the number on your account" — nobody can email from a phone
        // number (audit CONT-03).
        text: "Email privacy@desiauction.in from the email address on your account. If your account uses only a mobile number, write from any address and include that number; we will confirm it is you before we act.",
      },
    ],
  },
  {
    slug: "disclaimer",
    title: "Disclaimer",
    summary:
      "The limits of what the platform is and does: we record your tournament rather than run it, give no professional advice, and are in beta.",
    effective: "16 Jul 2026",
    versions: [BETA_DRAFT],
    blocks: [
      DRAFT_NOTICE,
      { kind: "heading", level: 2, text: "We record; we do not run your tournament" },
      {
        kind: "paragraph",
        text: "DesiAuction is record-keeping and coordination software. Organizers run their own tournaments and handle their own money. We are not a party to the transactions between organizers, owners and players, and we are not a payment processor or financial institution.",
      },
      { kind: "heading", level: 2, text: "No professional advice" },
      {
        kind: "paragraph",
        text: "Nothing in the product or its documents — including exports and tax-related documents — is legal, financial, or tax advice. Consult your own accountant or advisor for your obligations.",
      },
      { kind: "heading", level: 2, text: "Beta" },
      {
        kind: "paragraph",
        text: "During beta, the service is provided as-is. We work hard to keep it reliable, but we do not warrant uninterrupted or error-free operation.",
      },
    ],
  },
  {
    /*
     * REQUIRED, AND ABSENT UNTIL NOW.
     *
     * IT (Intermediary Guidelines) Rules 2021 Rule 3(2) requires a platform to
     * publish the name and contact of a Grievance Officer, the mechanism for
     * making a complaint, an acknowledgement within 24 hours and a resolution
     * within 15 days. The Consumer Protection (E-Commerce) Rules 2020 ask for
     * the same officer plus the operator's legal name and address.
     *
     * The timelines and the mechanism are OURS to state and are stated here.
     * The officer's name and the registered address are founder-held facts this
     * repository cannot invent — `identityBlocks()` renders them when they are
     * set and says plainly that they are not when they are not, and
     * `preflight:production` refuses a deploy in the meantime.
     */
    slug: "grievances",
    title: "Grievance Redressal",
    summary:
      "How to raise a complaint with DesiAuction, who handles it, our 24-hour acknowledgement and 15-day resolution, and where to go if it is not resolved.",
    effective: "23 Aug 2026",
    versions: [BETA_DRAFT],
    blocks: [
      DRAFT_NOTICE,
      {
        kind: "paragraph",
        text: "If something about DesiAuction has gone wrong for you — your data, a payment, another person's conduct, a decision an organizer made using the platform, or anything we have done — this is how to raise it and what we will do about it.",
      },
      { kind: "heading", level: 2, text: "How to raise a grievance" },
      {
        kind: "paragraph",
        text: "Write to {0} with GRIEVANCE in the subject line. Tell us what happened, when, and which tournament it concerns — the season name is usually enough for us to find everything else. If it concerns your personal data specifically, {1} reaches the same people and keeps it in one thread.",
        links: [
          { text: "support@desiauction.in", href: "mailto:support@desiauction.in" },
          { text: "privacy@desiauction.in", href: "mailto:privacy@desiauction.in" },
        ],
      },
      { kind: "heading", level: 2, text: "What we commit to" },
      {
        kind: "list",
        items: [
          {
            text: "We acknowledge your complaint within 24 hours of receiving it, with a reference you can quote.",
          },
          {
            text: "We resolve it within 15 days, and tell you what we did. If we cannot, we tell you why and what happens next — within the same 15 days, not after them.",
          },
          {
            text: "A request to take down content about you, where the law requires it, is acted on within 72 hours.",
          },
          {
            text: "We keep a record of every grievance and its outcome. Nothing is closed by going quiet.",
          },
        ],
      },
      { kind: "heading", level: 2, text: "What we cannot resolve" },
      {
        kind: "paragraph",
        text: "We record what happens on the platform; we do not run your tournament. A dispute about a bid your own auctioneer accepted, a payment between you and your organizer, or a selection decision, belongs with the people who made it — and the ledger will show you exactly what was recorded, which is usually what the argument needed. We will help you read it. We will not change it: nothing on the ledger is edited after the fact, by anyone, including us.",
      },
      { kind: "heading", level: 2, text: "If we have not resolved it" },
      {
        kind: "paragraph",
        text: "A complaint about your personal data that we have not resolved to your satisfaction can be taken to the Data Protection Board of India, under the Digital Personal Data Protection Act, 2023. A consumer complaint can be taken to the National Consumer Helpline or the consumer commission with jurisdiction over you. Raising it with us first is not a condition of either, but it is usually faster.",
      },
      { kind: "heading", level: 2, text: "Grievance Officer" },
      ...identityBlocks(),
    ],
  },
  {
    slug: "competition-terms",
    title: "Season Participation Terms",
    summary:
      "The terms for taking part in a season run on DesiAuction: your agreement is with the organizer, an owner's bids are binding, and the auction record is final.",
    effective: "16 Jul 2026",
    versions: [BETA_DRAFT],
    blocks: [
      DRAFT_NOTICE,
      { kind: "heading", level: 2, text: "Between you and your organizer" },
      {
        kind: "paragraph",
        text: "When you register for or take part in a season, your agreement about eligibility, fees, dues, rules and prizes is with that season's organizer — not with DesiAuction. The organizer sets those terms; the platform records what happens.",
      },
      { kind: "heading", level: 2, text: "What you agree to" },
      {
        kind: "list",
        items: [
          { text: "Your registration details are accurate and yours." },
          {
            text: "Bids you place as an owner are binding commitments to pay the amounts you win, per your organizer's terms.",
          },
          { text: "The auction record is the authoritative account of the night." },
        ],
      },
      { kind: "heading", level: 2, text: "Money" },
      {
        kind: "paragraph",
        text: "Payments and refunds for a season — purses, dues, entry fees — are collected and settled by your organizer, through whatever channels they use (cash, UPI, bank transfer). DesiAuction records these but does not hold or move your money.",
      },
      { kind: "heading", level: 2, text: "Questions" },
      {
        kind: "paragraph",
        text: "For anything about a specific season — eligibility, fees, a dispute — contact that season's organizer directly. For platform issues, contact us.",
      },
    ],
  },
];

export function legalDocument(slug: string): LegalDocument | undefined {
  return LEGAL_DOCUMENTS.find((doc) => doc.slug === slug);
}
