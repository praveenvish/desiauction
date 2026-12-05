import type { Block } from "./blocks";

/**
 * PX-10 Help Centre content (PX-1 05 §8: the ten launch articles), grouped into
 * the guide categories the CTO named. Every article describes the platform AS
 * BUILT — the capabilities of IP-1…IP-6 and their PX-2…PX-9 surfaces. No
 * workflow here is invented; where a screenshot belongs, none is faked (image
 * capture is PX-1 content debt §13, noted in the delivery risks).
 */

export interface HelpCategory {
  readonly slug: string;
  readonly title: string;
  readonly description: string;
}

export interface HelpArticle {
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly category: string;
  readonly readMinutes: number;
  /**
   * A shorter <title> when "{title} · Help · DesiAuction" would run past the
   * ~65 characters a search result shows (audit CONT-10). The page heading
   * keeps `title`.
   */
  readonly seoTitle?: string;
  /**
   * When the article's WORDS last changed (ISO date). The sitemap's `lastmod`
   * reads it, so bump it only for a real content change: a date that moves on
   * every deploy teaches search engines to ignore it.
   */
  readonly updatedOn: string;
  readonly blocks: readonly Block[];
}

export const HELP_CATEGORIES: readonly HelpCategory[] = [
  {
    slug: "getting-started",
    title: "Getting started",
    description:
      "New to DesiAuction? Sign in, find your way around, learn who can do what, and follow the whole journey of your first auction night.",
  },
  {
    slug: "organizer",
    title: "Organizer guide",
    description:
      "For organizers: set up a season and its teams, open registration, import players from a Google Form, build fixtures and score matches live.",
  },
  {
    slug: "player",
    title: "Player & owner guide",
    description:
      "Register for a season, join a team, and, as a team owner, bid for players on auction night.",
  },
  {
    slug: "auction",
    title: "Auction guide",
    description:
      "Prepare the room, conduct the live auction, and put the right screen in front of everyone watching.",
  },
  {
    // Was two single-article sections — "Settlement guide" and "Financial
    // operations guide" — each a full heading plus lead for one card, which
    // stretched an eight-section index most of a screen for two entries. One
    // money section now holds both articles. The description keeps the finops
    // blurb's honesty rule: it names only what a screen can actually do (the
    // issuance lane still refuses invoices, no screen reaches the exporter,
    // and there is no fiscal close).
    slug: "money",
    title: "Money & records",
    description:
      "Record collections, handle waivers, issue receipts, and keep a sealed document register.",
  },
];

/**
 * The contact footer on every article. Two defects, both fixed here:
 *
 *   • the address was plain text on all twelve pages — a callout could not carry
 *     a link at all until `Block` gained the field (content/blocks.tsx). The
 *     first link is now a real mailto:;
 *   • "put THAT in the subject line" named nothing. The string is AUCTION NIGHT
 *     (content/support.ts), and the second link pre-fills it so the reader does
 *     not have to retype a phrase we never told them.
 */
const CONTACT_FOOTER: Block = {
  kind: "callout",
  tone: "info",
  text: "Still stuck? Email {0} and we'll get back within a day. If it's happening during a live auction, {1} — those go to the front of the queue.",
  links: [
    { text: "support@desiauction.in", href: "mailto:support@desiauction.in" },
    {
      text: "put AUCTION NIGHT in the subject line",
      href: "mailto:support@desiauction.in?subject=AUCTION%20NIGHT",
    },
  ],
};

export const HELP_ARTICLES: readonly HelpArticle[] = [
  // --- Getting started -----------------------------------------------------------------
  {
    slug: "getting-started",
    title: "A tour of DesiAuction",
    summary:
      "What DesiAuction does, how clubs, tournaments and seasons fit together, and where to go next: the place to start if you are new.",
    category: "getting-started",
    readMinutes: 4,
    updatedOn: "2026-09-20",
    blocks: [
      {
        kind: "paragraph",
        text: "DesiAuction runs the player auction for a tournament: registration, the live auction night, and the money afterwards — with one shared truth on every screen. This tour explains how the product is laid out so you can find the rest.",
      },
      /*
       * DO NOT LIST THE MENU ITEM BY ITEM HERE. This section used to name "the
       * four places you'll work" — and before that five, naming a Money page
       * that had been withdrawn — so the help center was a second, stale copy
       * of an array in components/shell/nav.ts, wrong every time the array
       * moved and read by the people least able to tell.
       *
       * Under RN-1 it cannot be a list at all: the menu is built per person
       * from what they do, so there is no single set of names to print. What
       * generalises is the RULE, which is also the more useful thing to teach.
       */
      { kind: "heading", level: 2, text: "Your menu is yours" },
      {
        kind: "paragraph",
        text: "The menu down the left (along the bottom, on a phone) is built from what you actually do here, so no two people see quite the same one. Run a club and you get your tournaments and organizations; own a team and you get your team and, on the night, the auction room; play and you get your record and a way to find tournaments. Nothing you cannot use is ever offered — if a place is not in your menu, it is not a place you have.",
      },
      {
        kind: "paragraph",
        text: "If you run seasons you also get three cross-season desks: {0} is everyone across every season you run, {1} is every auction night with the right door for your role, and {2} is registrations, fees and spend per season.",
        links: [
          { text: "Players", href: "/players" },
          { text: "Auctions", href: "/auctions" },
          { text: "Reports", href: "/reports" },
        ],
      },
      {
        kind: "paragraph",
        text: "{0} is always the first item, and it is the one page that shows everything you have at once — so anything your menu is too short to list is one tap away there. Notifications, your account and this help center sit together underneath, on every screen.",
        links: [{ text: "Home", href: "/home" }],
      },
      {
        // /money is a real page and reaches the menu only for people who hold
        // the books, so a team owner owed a receipt still has to be told.
        kind: "paragraph",
        text: "One page worth bookmarking either way: {0} lists every receipt a club has issued to a team you bid for. It joins the menu only for people who hold a club's books, so if you do not, come back here for it.",
        links: [{ text: "Money", href: "/money" }],
      },
      { kind: "heading", level: 2, text: "Roles are grants, not titles" },
      {
        kind: "paragraph",
        text: "DesiAuction never asks \"are you an admin?\". It asks whether you hold a specific capability on a specific thing — running an organization, conducting an auction, handling the money. That's why owning an organization doesn't automatically let you touch its books: money authority is a separate, deliberate grant. Your organizer hands out grants from the organization page — {0} names every role and what it can do.",
        links: [{ text: "the roles guide", href: "/help/roles-and-grants" }],
      },
      { kind: "heading", level: 2, text: "Where to go next" },
      {
        kind: "list",
        items: [
          {
            text: "Organizing a tournament? Start with {0}.",
            links: [{ text: "setting up a season", href: "/help/competition-setup" }],
          },
          {
            text: "Playing or owning a team? Read {0}.",
            links: [{ text: "registering and bidding", href: "/help/for-owners" }],
          },
          {
            text: "Running auction night? See {0}.",
            links: [{ text: "the end-to-end walkthrough", href: "/help/auction-night" }],
          },
        ],
      },
      CONTACT_FOOTER,
    ],
  },
  {
    slug: "signing-in",
    title: "Signing in, passkeys and account safety",
    summary: "A one-time code, then add a passkey — and keeping your account secure.",
    category: "getting-started",
    readMinutes: 3,
    updatedOn: "2026-09-25",
    blocks: [
      { kind: "heading", level: 2, text: "Signing in with a one-time code" },
      {
        kind: "paragraph",
        text: "DesiAuction signs you in with a one-time code — no password. Enter your email or mobile number, whichever your sign-in screen offers, and we send a 6-digit code to it. Enter the code and you're in; after that, add a passkey so the next sign-in is a single tap. The first time, we ask your name; it appears on team sheets and the auction stage.",
      },
      {
        kind: "callout",
        tone: "info",
        // The real numbers, from server/auth/otp.ts: CODE_TTL_MS (5 min),
        // RESEND_COOLDOWN_MS (30s), MAX_PER_HOUR (5), MAX_ATTEMPTS (5),
        // WRONG_GUESSES_PER_HOUR (25). A reader stuck at the code step could
        // not previously find out why.
        text: "A code is valid for five minutes. You can ask for another after 30 seconds, and for up to five in an hour; five wrong entries lock that code, and a run of wrong entries pauses sign-in for up to an hour. Those limits protect your account — and once you have a passkey you never wait for a code again.",
      },
      { kind: "heading", level: 2, text: "Add a passkey" },
      {
        kind: "paragraph",
        // "under Security" named a section /account does not have. Its headings
        // are Profile, Passkeys, Active sessions, Security activity,
        // Notifications and Your data — and there IS a public /security page
        // about the ledger, so a reader following the old instruction landed on
        // marketing copy instead of their own account.
        text: "A passkey lets you sign in with your device's fingerprint, face, or screen lock — no code to wait for. Add one from your {0} page, under Passkeys. You can add more than one (phone and laptop, say) and name each, so you always have a way in.",
        links: [{ text: "Account", href: "/account" }],
      },
      { kind: "heading", level: 2, text: "Staying safe" },
      {
        kind: "list",
        items: [
          { text: "We will never ask for your sign-in code. Anyone who does is not us." },
          {
            text: "See every device signed into your account under {0} → Active sessions, and sign out any you don't recognize.",
            links: [{ text: "Account", href: "/account" }],
          },
          { text: "The email or number you sign in with is your way in here — keep it safe." },
        ],
      },
      CONTACT_FOOTER,
    ],
  },
  {
    slug: "auction-night",
    title: "Running your first auction night",
    summary: "The whole journey, end to end: from creating a season to closing the books.",
    category: "getting-started",
    readMinutes: 8,
    updatedOn: "2026-12-05",
    blocks: [
      {
        kind: "paragraph",
        text: "This is the map of an entire tournament on DesiAuction. Each step links to the detailed guide.",
      },
      { kind: "heading", level: 2, text: "Before the night" },
      {
        kind: "steps",
        items: [
          {
            text: "Create an organization, then a season inside it. See {0}.",
            links: [{ text: "season setup", href: "/help/competition-setup" }],
          },
          {
            text: "Open registration and share the link. Players sign up with one tap; you approve, waitlist, or import a roster. See {0}.",
            links: [{ text: "the registration desk", href: "/help/registration-desk" }],
          },
          {
            text: "Build fixtures if your tournament needs a schedule. See {0}.",
            links: [{ text: "fixtures", href: "/help/fixtures" }],
          },
          {
            text: "Set up the auction: teams, owners, purses, and the lots to be sold. See {0}.",
            links: [{ text: "auction setup", href: "/help/auction-setup" }],
          },
        ],
      },
      { kind: "heading", level: 2, text: "On the night" },
      {
        kind: "steps",
        items: [
          {
            text: "Open the cockpit and go live. Every bid is checked on the server and lands on the projector, every owner's phone, and every spectator's screen at the same instant.",
          },
          {
            text: "Call lots, take bids, and mark each SOLD. If something goes wrong, you can undo, pause, and the room recovers itself. See {0}.",
            links: [{ text: "conducting the auction", href: "/help/conducting-the-auction" }],
          },
          {
            text: "Spectators watch a public stage — no sign-in needed — if you've made the season public.",
          },
        ],
      },
      { kind: "heading", level: 2, text: "After the gavel" },
      {
        kind: "steps",
        items: [
          {
            text: "On the Money page, open the settlement case: what each team owes, worked out from the auction. Record what comes in, handle any waivers, and close the case. See {0}.",
            links: [{ text: "money after the gavel", href: "/help/money-after-the-gavel" }],
          },
          {
            text: "Issue receipts and keep a sealed document register. See {0}.",
            links: [
              { text: "receipts and your document register", href: "/help/receipts-and-exports" },
            ],
          },
        ],
      },
      {
        kind: "callout",
        tone: "success",
        text: "That's the whole arc: register, auction, settle, receipt. Every rupee is accounted for, and the ledger is immutable.",
      },
      CONTACT_FOOTER,
    ],
  },

  {
    // NEW — the positive counterpart to the false privacy claim that used to
    // sit in the fixtures article ("registration lists are never exposed").
    // Every disclosure below was read off the public routes: /c, /c/[slug] and
    // /c/[slug]/p/[number].
    slug: "whats-public",
    title: "What's public about you and your tournament",
    summary:
      "Exactly what a stranger with a link can see about you and your tournament once a season is published, and what nobody can ever see.",
    category: "getting-started",
    readMinutes: 4,
    updatedOn: "2026-12-05",
    blocks: [
      {
        kind: "paragraph",
        text: "A tournament starts private. Publishing it is a real disclosure, not just a listing, so here is precisely what changes.",
      },
      { kind: "heading", level: 2, text: "Before you publish" },
      {
        kind: "paragraph",
        text: "Nothing is reachable without an account. The season, its players, its fixtures and its auction are visible only to your organization — the season's public address returns the same not-found page a made-up address does. Opening registration does not change this: it opens the door, not the roster. The one thing that works either way is the registration link itself, which is meant to be shared — a signed-out stranger opening it is asked to sign in, and only once you publish does it show them the season's name and dates first.",
      },
      { kind: "heading", level: 2, text: "After you publish" },
      {
        kind: "list",
        items: [
          {
            text: "The season is listed in the public {0} directory, with its name, organization, location and dates.",
            links: [{ text: "tournaments", href: "/c" }],
          },
          {
            text: "Its page shows the approved player pool, the teams and their squads, and any fixtures you have published.",
          },
          {
            // Was "their photo if they uploaded one": an organizer's upload is
            // published too, for a confirmed adult (audit CONT-01).
            text: "Each approved player gets their own page — name, number, playing role, age and styles if given, which team signed them, and a photo if the player or you added one and the player is a confirmed adult (a date of birth showing 18 or older, or your confirmation that they are). A player whose date of birth shows they are under 18 appears by initials only, with no age or photo.",
          },
          {
            text: "Anyone with the link can watch the live auction, the venue board and the broadcast overlay, with no sign-in.",
          },
        ],
      },
      { kind: "heading", level: 2, text: "What is never public" },
      {
        kind: "list",
        items: [
          { text: "Phone numbers. They appear on no page a visitor can reach, published or not." },
          {
            text: "Money. Dues, collections, receipts and the ledger are behind a grant, always.",
          },
          { text: "Anything about a season you have not published." },
          {
            text: "The player pool as a file. No visitor can bulk-download it. Your own export of the registrations lives on the registration desk, and every export is recorded against whoever took it.",
          },
        ],
      },
      {
        kind: "callout",
        tone: "info",
        text: "Player pages are built to be shared — they carry a preview card for messaging apps — and are marked not to be indexed by search engines. The season's page is not, so the names in its player pool can turn up in web searches. Tell your players that their name, role and team become public when you publish.",
      },
      CONTACT_FOOTER,
    ],
  },
  {
    // NEW. The product has four capability partitions and eight named roles and
    // the help center named none of them. The specific trap this article exists
    // to prevent: `org:staff` (packages/core/src/capabilities.ts) holds neither
    // `auction.conduct` nor `auction.override`, so a "staff" secretary can
    // follow the whole auction guide and be refused at go-live.
    slug: "roles-and-grants",
    title: "Who can do what: roles and grants",
    summary: "The four separate keys — organization, auction, settlement and finance.",
    category: "getting-started",
    readMinutes: 6,
    updatedOn: "2026-12-05",
    blocks: [
      {
        kind: "paragraph",
        text: "DesiAuction never asks whether you are an admin. It asks whether you hold a particular capability on a particular thing. A grant is what gives you one, and grants come in named sets for convenience only.",
      },
      { kind: "heading", level: 2, text: "Running the organization" },
      {
        kind: "definitions",
        items: [
          {
            term: "Owner",
            def: "Everything about the club and its competitions — members, tournaments, seasons, teams, registrations, venues and fixtures — plus the two auction-night capabilities, conducting and undo. Owners are also the only people who can hand out grants.",
          },
          {
            term: "Staff",
            def: "The day job: tournaments, teams, registrations, player verification, venues and fixtures. Staff can set an auction up completely, and cannot conduct it.",
          },
          { term: "Viewer", def: "Can see the workspace and change nothing." },
        ],
      },
      // The Auctioneer (capability set auction:conductor, issued on one season)
      // shipped without a help line, and the callout below said only an owner
      // could run the gavel (audit CONT-08). Checked against
      // auction/auctioneer-panel.tsx and server/auction/auctioneer-actions.ts.
      { kind: "heading", level: 2, text: "Running one auction night: the Auctioneer" },
      {
        kind: "paragraph",
        text: "An owner can appoint an Auctioneer for one season: someone who runs that season's auction room without owning the club. On the season's Auction page, an owner finds the Auctioneer card, picks a club member and presses Make auctioneer. The person must already be a member of the club (invite them from the club page first), and cannot own a team in that season, because the auctioneer sees every team's purse.",
      },
      {
        kind: "paragraph",
        text: "An Auctioneer can open the auction, call players and bring the hammer down. Undoing a sale, ending the auction for good, issuing paddles and sending owner links stay with the club's owners, and an Auctioneer sees no money and nothing outside that season. An owner removes the appointment from the same card.",
      },
      {
        kind: "callout",
        tone: "warning",
        text: "This is the one that catches people out. Staff can build the whole auction — teams, purses, paddles, players to call — but cannot run it. On auction night the gavel is held by a club owner or by an Auctioneer an owner appoints on the Auction page. Decide who is holding the gavel before the night, not on it.",
      },
      { kind: "heading", level: 2, text: "The money is a separate key" },
      {
        kind: "paragraph",
        text: "Owning the organization does not give you its books. Settlement and finance are their own partitions, granted deliberately and separately:",
      },
      {
        kind: "definitions",
        items: [
          {
            term: "Settlement officer",
            def: "Records collections against what teams owe, and works the case.",
          },
          {
            term: "Settlement controller",
            def: "Everything an officer can do, plus waivers, adjustments and closing the case.",
          },
          {
            term: "Finance clerk",
            def: "Sees the finance workspace, issues documents and dispatches them.",
          },
          {
            term: "Finance accountant / controller",
            def: "The wider finance workspace, up to declaring the organization's financial profile and opening a numbering series.",
          },
        ],
      },
      { kind: "heading", level: 2, text: "Asking for a grant" },
      {
        kind: "paragraph",
        text: "If a desk isn't there, you don't hold its grant — the platform hides what you cannot use rather than showing you a locked door. Ask an owner of the organization; grants are issued from the organization page and can be revoked the same way.",
      },
      CONTACT_FOOTER,
    ],
  },
  {
    // NEW (audit CONT-S2). The product's own words — season vs tournament,
    // purse, paddle, lot, grant — were explained only deep inside other
    // articles. One short page, every definition true of the product as built.
    slug: "words-you-will-see",
    title: "Words you'll see: a short glossary",
    summary:
      "Tournament, season, pool, purse, paddle and the other words DesiAuction uses, explained in plain English for organizers, owners and players.",
    category: "getting-started",
    readMinutes: 3,
    updatedOn: "2026-12-05",
    blocks: [
      {
        kind: "paragraph",
        text: "DesiAuction uses a handful of words in a particular way. Here is what each one means.",
      },
      { kind: "heading", level: 2, text: "Your league" },
      {
        kind: "definitions",
        items: [
          {
            term: "Club",
            def: "Your organization on DesiAuction: the people who run things, and everything they run.",
          },
          {
            term: "Tournament",
            def: "Your league's name, such as “Malad Premier League”. It stays the same from year to year.",
          },
          {
            term: "Season",
            def: "One year of a tournament, with its own dates, teams, players and auction. You add a new season each time you run it.",
          },
          {
            term: "Organizer",
            def: "Anyone who runs a season for the club: its owners and staff.",
          },
        ],
      },
      { kind: "heading", level: 2, text: "The auction" },
      {
        kind: "definitions",
        items: [
          {
            term: "Pool",
            def: "The approved players who can be bought at the auction. Icon and retained players are already on a team, so they are not in it.",
          },
          {
            term: "Purse",
            def: "The money, or points, each team has to spend at the auction. Every team starts with the same purse, and nobody can bid past what they have left.",
          },
          { term: "Base price", def: "The price at which bidding for a player starts." },
          {
            term: "Owner",
            def: "The person who bids for a team. An owner joins by a link the organizer sends them.",
          },
          {
            term: "Paddle",
            def: "A team's right to bid, held on the owner's phone. Accepting the owner link does not give it: the organizer grants the paddle, and the owner then claims it in the auction room.",
          },
          {
            term: "Auctioneer",
            def: "The person running the room on the night: a club owner, or someone an owner appoints for that season.",
          },
          {
            term: "Cockpit",
            def: "The screen the auctioneer runs the night from: calling each player, taking bids and marking the result.",
          },
          {
            term: "Lot",
            def: "The word the organizer's auction setup and the cockpit use for one player put up for bidding, in the order you queue them. The big screen and the owners' phones just say player.",
          },
          {
            term: "SOLD and PASSED",
            def: "SOLD: the highest bid wins the player for that team. PASSED: nobody bid when the player was called. The big screen and the owners' phones say PASSED; the organizer's own lists call it Unsold.",
          },
        ],
      },
      { kind: "heading", level: 2, text: "Who can do what" },
      {
        kind: "definitions",
        items: [
          {
            term: "Grant",
            def: "Permission to do a particular thing, given to a person by a club owner.",
          },
          {
            term: "Money",
            def: "Where what each team owes after the auction is recorded and receipts are issued. It needs its own grant: owning the club is not enough.",
          },
        ],
      },
      {
        kind: "paragraph",
        text: "More on who can do what is in {0}.",
        links: [{ text: "roles and grants", href: "/help/roles-and-grants" }],
      },
      CONTACT_FOOTER,
    ],
  },

  // --- Organizer -----------------------------------------------------------------------
  {
    slug: "competition-setup",
    title: "Setting up a season and opening registration",
    summary:
      "How to create a season inside your tournament, add its teams, and open registration so players can sign up from one shared link.",
    category: "organizer",
    readMinutes: 5,
    updatedOn: "2026-08-03",
    blocks: [
      { kind: "heading", level: 2, text: "Create the season" },
      {
        kind: "paragraph",
        text: "Seasons live inside an organization. From {0}, create one; from its page, create a season with a name and season. It starts private — only your team can see it.",
        links: [{ text: "Organizations", href: "/orgs" }],
      },
      { kind: "heading", level: 2, text: "Make it public (optional)" },
      {
        kind: "paragraph",
        // "publishing is about discovery, not access" was half false and the
        // wrong half. Register: true, the link works unpublished. Spectate:
        // FALSE — the spectate page falls back to the member-gated view, whose
        // liveGate requires a session AND membership, so an unpublished season
        // bounces a stranger to /login. Publishing is exactly about access for
        // spectators.
        text: "Publishing a season lists it in the public {0} directory and lets anyone watch the auction live, with no sign-in. Until you publish, the register link still works for anyone you send it to — but the spectate link does not: on an unpublished season only members of your organization can watch, and everyone else is asked to sign in. If you want a hall full of spectators, publish before the night.",
        links: [{ text: "tournaments", href: "/c" }],
      },
      { kind: "heading", level: 2, text: "Open registration" },
      {
        kind: "steps",
        items: [
          { text: "Open registration from the season's Overview." },
          {
            text: "Share the register link with players. They sign in and fill in their details.",
          },
          { text: "Applications arrive on the Registrations tab for you to approve." },
        ],
      },
      {
        kind: "callout",
        tone: "info",
        text: "Team owners are invited separately, by link — see the auction setup guide. Registration is for players.",
      },
      CONTACT_FOOTER,
    ],
  },
  {
    slug: "registration-desk",
    title: "The registration desk: approving, waitlisting, importing",
    seoTitle: "Registration desk: approve, waitlist, import",
    summary: "Work through applications, run a waitlist, and import a roster from CSV.",
    category: "organizer",
    readMinutes: 5,
    updatedOn: "2026-09-24",
    blocks: [
      { kind: "heading", level: 2, text: "Working through applications" },
      {
        kind: "paragraph",
        text: "The Registrations tab shows every application with its status. Approve the ones you want, waitlist the ones you might, and decline the rest with a reason. Each decision notifies the player in their inbox.",
      },
      {
        kind: "definitions",
        items: [
          {
            term: "Approved",
            def: "The player is in, and eligible to be entered into the auction as a lot.",
          },
          { term: "Waitlisted", def: "Held for now; if a spot opens they're next in line." },
          {
            term: "Declined",
            def: "Not approved this time. The reason category is shared with the player.",
          },
        ],
      },
      { kind: "heading", level: 2, text: "Importing a roster" },
      {
        kind: "paragraph",
        text: "Already have your players in a spreadsheet? Import them from CSV instead of collecting registrations one by one. The desk validates each row and tells you exactly which ones need fixing before it commits anything — no half-imports. Running registration on a Google Form? See {0}.",
        links: [{ text: "Import players from a Google Form", href: "/help/google-form-import" }],
      },
      {
        kind: "callout",
        tone: "warning",
        text: "You can keep registering and importing right up until you close registration. Once the auction is built from the approved list, keep the roster stable — late changes mean rebuilding lots.",
      },
      CONTACT_FOOTER,
    ],
  },
  {
    // NEW (2026-09-25). Written against the shipped import dialog: the Google
    // Sheet connect + "Sync new players" (0093), the photo step that fetches by
    // each row's Drive link (0092), the one-line column summary, "Fix here",
    // and the messages the parser actually produces. Nothing here is planned.
    slug: "google-form-import",
    title: "Import players from a Google Form",
    summary:
      "Connect your form's Google Sheet once, then bring in new players — and their photos — with one click.",
    category: "organizer",
    readMinutes: 4,
    updatedOn: "2026-09-30",
    blocks: [
      {
        kind: "paragraph",
        text: "Most clubs collect registrations on a Google Form. You don't need to retype anyone or rename a single column: connect the form's responses sheet, check the preview, and import. Photos players uploaded to the form come in right after, each on the right player.",
      },
      { kind: "heading", level: 2, text: "Before you start" },
      {
        kind: "list",
        items: [
          {
            text: "In Google Forms, open Responses → Link to Sheets, if your form isn't linked to a sheet already.",
          },
          {
            text: "Use the Google account that owns the form — or one the form's sheet and photo folder are shared with.",
          },
          { text: "Your season's registration should be open (the Players tab → Import players)." },
        ],
      },
      { kind: "heading", level: 2, text: "The first import" },
      {
        kind: "steps",
        items: [
          { text: "Go to your season's Players tab and press Import players." },
          {
            text: "Press Connect Google Sheet. A Google window opens: choose your account and allow access. DesiAuction can only open the files you pick in the next step — nothing else in your Drive.",
          },
          { text: "Pick your form's responses sheet." },
          {
            text: "Check the line that says which columns matched (for example Player's Name → Player name, Photo → Photo (Google Drive link)). If one is wrong, press Change column matching and fix it — we remember your choice for next time.",
          },
          {
            text: "Read the preview: how many players are ready, how many uploaded a photo in your form, and anything that needs fixing. We find the photo question by its Google Drive links, whatever you called it — a payment screenshot or ID card upload is never taken for the photo. Nothing is saved until you press Import.",
          },
          {
            text: "Press Import. Google's photo picker then opens by itself, showing only your players' photos: select them all and press Select.",
          },
          { text: "Check the photos against the names and press Upload." },
        ],
      },
      { kind: "heading", level: 2, text: "When more players register" },
      {
        kind: "paragraph",
        text: "Open Import players and press Sync new players. We read your sheet again and show what changed — for example 3 new · 107 unchanged — so nobody is imported twice. Press Import, and the photo picker opens with only the new players' photos.",
      },
      { kind: "heading", level: 2, text: "What the messages mean" },
      {
        kind: "definitions",
        items: [
          {
            term: "Submitted the form twice",
            def: "Two rows share a name and phone number. Import the rest and skip the copy — and check the player wasn't charged twice.",
          },
          {
            term: "Duplicate phone — same number as …",
            def: "Two different people gave one number, often a family phone. Each player needs their own number: press Fix here and enter theirs.",
          },
          {
            term: 'Invalid phone "9.87654E+09"',
            def: "A spreadsheet program turned the number into a formula. Download or sync the sheet from Google again instead of re-saving it in Excel.",
          },
          {
            term: "Values to place",
            def: 'An answer we can\'t read on our own — say a role called "Batting Allrounder" or a price band called "Category 1". Choose what it means once; every row with that answer follows.',
          },
          {
            term: "Needs fixing",
            def: "Each problem names the player and the row of your sheet. Press Fix here to correct it in place, or import everyone else and come back to it.",
          },
        ],
      },
      {
        kind: "callout",
        tone: "info",
        text: 'Got a transaction ID column? Tick "Mark new players who gave a transaction ID as paid" before importing — only once you\'ve checked the payments. Everyone else starts as fee pending.',
      },
      { kind: "heading", level: 2, text: "Prefer downloading?" },
      {
        kind: "paragraph",
        text: "In Google Forms, open Responses → ⋮ → Download responses (.csv) and drop the .zip into Import players — no need to unzip it. If the form had a photo question, the Photos step opens right after the import: press Get photos from Google Drive and select them all. Only if your photos aren't in the form, drop them (or a .zip of them) on the Photos step instead; anything we can't match, you pick the player for.",
      },
      {
        kind: "callout",
        tone: "success",
        text: "Your data stays yours. We only see the sheet and photos you pick, the Google sign-in is never stored, and you can remove DesiAuction's access any time from the security settings of your Google account (under third-party apps and services).",
      },
      CONTACT_FOOTER,
    ],
  },
  {
    // NEW. The icon rule materially changes how an organizer builds the lot
    // list — an icon is pre-signed and never reaches the block — and the help
    // centre documented none of it while the release notes claimed articles
    // "covering the whole journey". Every statement below is read off the
    // shipped code: the Icon/Captain toggles and their mutual exclusion
    // (registrations dashboard), the pool filter that drops icons
    // (server/auction/auction-ready.ts), the "Icon with no team" warning, and
    // the coach editor on the Teams tab.
    slug: "icons-captains-and-coaches",
    title: "Icons, captains and coaches",
    summary: "Pre-sign your marquee players, mark the captains, and name each team's coach.",
    category: "organizer",
    readMinutes: 4,
    updatedOn: "2026-08-03",
    blocks: [
      {
        kind: "paragraph",
        text: "Not every player goes under the hammer. Most tournaments keep one or two marquee names attached to a team from the start, and most teams have a captain and a coach the room already knows. All three are marks you set on the registration desk and the Teams tab.",
      },
      { kind: "heading", level: 2, text: "Icons never enter the auction" },
      {
        kind: "paragraph",
        text: "An icon is a player pre-signed to a team. Mark an approved registration as Icon and it is removed from the auction pool — it will never be queued as a lot, never be called, and never be bid on. This is the one mark that changes what happens on the night, so set your icons before you build the lot list.",
      },
      {
        kind: "callout",
        tone: "warning",
        text: "An icon with no team is the trap. The player has left the pool and joined nobody, so they simply vanish from the night. The desk flags this as “Icon with no team” — assign the team as soon as you set the mark.",
      },
      { kind: "heading", level: 2, text: "Captains" },
      {
        kind: "paragraph",
        text: "Captain is a label, not a rule: a captain is still auctioned like anyone else, and the mark shows on the registration desk, the team sheet and the squad board. A player is either an Icon or a Captain, never both — marking one greys out the other.",
      },
      { kind: "heading", level: 2, text: "Coaches" },
      {
        kind: "paragraph",
        text: "A coach is a name on a team, not an account: type it into the coach field on the Teams tab and it appears wherever that team is listed. Coaches do not sign in, hold a paddle, or receive anything.",
      },
      CONTACT_FOOTER,
    ],
  },
  {
    slug: "fixtures",
    title: "Fixtures: generating, resolving conflicts, publishing",
    seoTitle: "Fixtures: generate, fix clashes, publish",
    summary:
      "Add your grounds, generate a round-robin schedule with no team or ground double-booked, fix any clashes, then publish the fixtures.",
    category: "organizer",
    readMinutes: 5,
    updatedOn: "2026-08-03",
    blocks: [
      { kind: "heading", level: 2, text: "Venues first" },
      {
        kind: "paragraph",
        text: "Fixtures need somewhere to happen. Add your grounds under the organization's Venues, with their available dates. The scheduler only ever places a match where and when a ground is actually free.",
      },
      { kind: "heading", level: 2, text: "Generate the schedule" },
      {
        kind: "paragraph",
        text: "From the Fixtures tab, generate a schedule. DesiAuction lays out the matches deterministically and flags any conflict — a team double-booked, a ground overcommitted — rather than quietly producing an impossible calendar.",
      },
      { kind: "heading", level: 2, text: "Resolve and publish" },
      {
        kind: "steps",
        items: [
          {
            text: "Work through any flagged conflicts on the calendar view until the schedule is clean.",
          },
          {
            text: "Publish. Published fixtures — dates, venues, match-ups — appear on the public season page for players and spectators.",
          },
        ],
      },
      {
        // The old sentence — "Player phone numbers and registration lists are
        // never exposed" — was a FALSE PRIVACY CLAIM, the most damaging kind.
        // Phone numbers: true, they appear on no public surface. Registration
        // lists: false. /c/[slug] renders a public Players section, and every
        // approved player has a link-shareable public profile at
        // /c/[slug]/p/[number] with an OG card. Say what is public instead, and
        // point at the article that spells it out.
        kind: "callout",
        tone: "info",
        text: "Phone numbers are never public — they appear on no page a visitor can reach. Names and squads are, once you publish: see {0}.",
        links: [{ text: "what's public about a tournament", href: "/help/whats-public" }],
      },
      CONTACT_FOOTER,
    ],
  },
  {
    // NEW (audit PROD-05). Live scoring shipped in PR #229 with no help page.
    // Checked: the pads (app/score/[fixtureId]/families — every sport pack but
    // esports has a scoring family), the Score home that lists today's
    // matches (app/score/page.tsx), the phone-first queue (queue.ts), "Hand
    // over scoring" and its ten-minute link (sheets/handover-sheet.tsx,
    // server/scoring/handover.ts), the public match page with scorecard,
    // board and overlay on a published season (app/c/[slug]/m/
    // [fixtureNumber], server/scoring/public-page.ts), results feeding the
    // table (server/scoring/finalize.ts), corrections after the finish going
    // through the finishing scorer or the organizer (server/scoring/append.ts).
    slug: "scoring-a-match",
    title: "Scoring a match live",
    summary:
      "Score each match from a phone, hand the scoring to someone else, and let players and fans follow the live score and scorecard on the match page.",
    category: "organizer",
    readMinutes: 4,
    updatedOn: "2026-12-05",
    blocks: [
      {
        kind: "paragraph",
        text: "Every sport except esports can be scored live from a phone: cricket and box cricket ball by ball, kabaddi raid by raid, badminton, table tennis, volleyball and pickleball point by point, football, hockey and basketball against the match clock, and battle royale by placings.",
      },
      { kind: "heading", level: 2, text: "Starting to score" },
      {
        kind: "steps",
        items: [
          {
            text: "If you were appointed as a scorer, or you manage a team, open Score from the menu: it lists the matches you can score today. The club's owners and staff can score their season's matches too, but have no Score item in the menu: on match day the match appears on Home under Your match-day work, with Open scoring list beside it.",
          },
          {
            text: "Pick the match, set it up (the format, the line-ups and, where the sport has one, the toss) and start entering play as it happens.",
          },
          {
            text: "Each entry is saved on the phone first, so a weak signal does not lose anything: the pad catches up with the server when the signal returns.",
          },
        ],
      },
      { kind: "heading", level: 2, text: "Handing over" },
      {
        kind: "paragraph",
        text: "Only one phone scores a match at a time. To pass the scoring to someone else — a scorer at the ground, or a teammate taking a turn — open the pad's menu and choose Hand over scoring. It makes a link that works for ten minutes; they open it, sign in and carry on where you left off.",
      },
      { kind: "heading", level: 2, text: "Everyone else follows along" },
      {
        kind: "paragraph",
        text: "On a published season, every match has a public live page with the score and the scorecard, which anyone with the link can open without signing in. The match also has a venue board for a screen at the ground and an overlay for a live stream. Every match, published season or not, also has a share link of its own: anyone who has it can follow the score and see the players' names without signing in.",
      },
      { kind: "heading", level: 2, text: "After the final whistle" },
      {
        kind: "paragraph",
        text: "When the match is finished, its result goes into the season's table. A finished match can be corrected only by the scorer who finished it or by the organizer, so the scorecard everyone has seen does not change behind their backs.",
      },
      CONTACT_FOOTER,
    ],
  },

  // --- Player & owner ------------------------------------------------------------------
  {
    slug: "registering-as-a-player",
    title: "Registering for a season",
    summary:
      "For players: how to register for a season from the link your organizer shares, what the organizer decides, and what happens once you are approved.",
    category: "player",
    readMinutes: 3,
    updatedOn: "2026-07-23",
    blocks: [
      { kind: "heading", level: 2, text: "Signing up" },
      {
        kind: "paragraph",
        text: "Your organizer shares a register link. Open it, sign in, and fill in your details. If you started and got interrupted, your draft is saved — come back to the same link and pick up where you left off.",
      },
      { kind: "heading", level: 2, text: "What happens next" },
      {
        kind: "list",
        items: [
          {
            text: "Your organizer reviews applications. You'll hear the outcome in your {0}.",
            links: [{ text: "inbox", href: "/inbox" }],
          },
          { text: "If you're approved, you may be entered into the auction as a lot." },
          {
            text: "You can see your registrations any time on {0}.",
            links: [{ text: "Home", href: "/home" }],
          },
        ],
      },
      CONTACT_FOOTER,
    ],
  },
  {
    slug: "for-owners",
    title: "For team owners: joining, bidding, your purse, what you owe",
    seoTitle: "Team owners: joining, bidding, purse and dues",
    summary: "Accept your invite, get your paddle granted, and understand your dues.",
    category: "player",
    readMinutes: 6,
    updatedOn: "2026-09-29",
    blocks: [
      { kind: "heading", level: 2, text: "Joining your team" },
      {
        kind: "paragraph",
        // FALSE CAPABILITY CLAIM (fixed): accepting an owner link makes you the
        // team's owner and an organization member. It does NOT give you a
        // paddle. `acceptOwnerJoin` writes membership + the AcceptOwnerInvite
        // command; the paddle comes from a SEPARATE `GrantPaddle` command the
        // organizer runs in the cockpit, and only then can you claim it. The
        // live room's own no-grant hint has always said so.
        text: "Owners are invited by link, and the link works once. Accepting makes you the owner of that team and takes you into the auction room — but it does not give you a paddle. Your organizer grants your paddle as a separate step in the cockpit; until they do, the room will tell you there's no grant yet and you cannot bid.",
      },
      {
        kind: "callout",
        tone: "warning",
        text: "Accepting is not the same as being able to bid. If you've accepted and the room says there's no paddle grant yet, ask your organizer to grant your paddle — nothing you can do on your own screen will change it.",
      },
      {
        kind: "list",
        items: [
          { text: "The link expires 7 days after your organizer creates it." },
          { text: "It works once — the first person to open and accept it becomes the owner." },
          {
            text: "Anyone holding the link can use it, so don't forward it. It is not tied to your phone number.",
          },
          {
            text: "If the link goes astray, tell your organizer straight away. They can withdraw it for as long as nobody has accepted it, and send a new one.",
          },
        ],
      },
      { kind: "heading", level: 2, text: "Bidding on the night" },
      {
        kind: "steps",
        items: [
          {
            text: "When a player is up, place your bid from your phone. The current bid and the leading team update live for everyone at once.",
          },
          { text: "Your purse is tracked as you go — you can never bid past what you have left." },
          {
            text: "When the auctioneer marks SOLD, the room hears the name and the price. If it's you, the player joins your squad.",
          },
        ],
      },
      {
        kind: "callout",
        tone: "info",
        text: "Every bid is verified on the server before it counts. What you see on your screen is what everyone sees — there is nothing to dispute afterwards.",
      },
      { kind: "heading", level: 2, text: "What you owe" },
      {
        // Two false claims removed. (1) DUES: /money runs one query,
        // myDocuments — there is no obligation, due or balance query behind it,
        // so nothing on that page tells an owner what they owe. (2) INBOX:
        // lib/inbox-events.ts is the complete label map and carries twelve
        // auth/profile/registration keys and no finance event at all; /money's
        // own source comment says "/inbox has no finance writer".
        kind: "paragraph",
        text: "After the auction, your organizer works out what you owe from the auction's own record and tells you directly — there is no running balance on your account today. What you do get is the paperwork: when your organizer records your payment, the receipt appears on {0}.",
        links: [{ text: "Money", href: "/money" }],
      },
      {
        kind: "callout",
        tone: "warning",
        text: "Your inbox carries sign-in, profile and registration news only. No receipt or payment is ever announced there, so check Money rather than waiting to be notified.",
      },
      CONTACT_FOOTER,
    ],
  },

  // --- Auction -------------------------------------------------------------------------
  {
    slug: "auction-setup",
    title: "Auction setup: teams, owners, purses, paddles, lots",
    seoTitle: "Auction setup: teams, owners, purses, paddles",
    summary:
      "Everything that must be in place before auction night: the auction's rules, the teams and their owners, each owner's paddle, and the players to call.",
    category: "auction",
    readMinutes: 6,
    updatedOn: "2026-09-29",
    blocks: [
      { kind: "heading", level: 2, text: "Build the auction" },
      {
        kind: "paragraph",
        text: "From the Auction tab, create the auction. You set the configuration — purses, squad sizes, the clock, base prices and, if you want one, a single bid increment — once, at creation. Leave the increment blank and rupee auctions use the standard ladder (+₹5,000 below ₹1 lakh, +₹10,000 below ₹5 lakh, +₹25,000 above); points auctions scale their steps to the purse. It's locked in from then on, so the night can't drift.",
      },
      { kind: "heading", level: 2, text: "Teams, owners and paddles" },
      {
        kind: "list",
        items: [
          { text: "Add the teams that will bid." },
          {
            // FALSE CAPABILITY CLAIM (fixed): the worst of the three. An
            // organizer who stopped at "they accept" arrived on the night with
            // owners who could not bid, because `GrantPaddle` is a separate
            // cockpit command the product never prompts for.
            text: "Invite each team's owner by link and send it to them yourself — the platform sends nothing. The link works once and expires in 7 days.",
          },
          {
            text: "When they accept, they become that team's owner. They do NOT yet have a paddle.",
          },
          {
            text: "Grant each accepted owner their paddle from the cockpit's Owners & paddles panel. This is a separate, deliberate step — without it nobody can bid.",
          },
          { text: "Every team starts with the same purse — the money they have to spend." },
        ],
      },
      {
        kind: "callout",
        tone: "warning",
        text: "Anyone holding an owner link can accept it, so check the number before you send. If one goes to the wrong person, withdraw it at once: on the auction's Owners & paddles panel, press Withdraw link beside the invitation, then create a new one. A link can be withdrawn only until somebody accepts it — after that the person is an owner, and removing them is a different step.",
      },
      { kind: "heading", level: 2, text: "Lots" },
      {
        kind: "paragraph",
        text: "Lots are the players to be sold. Queue your approved players as lots, in the order you want to call them. The Readiness check on the Auction tab tells you exactly what's still missing before you can go live — no guessing on the night.",
      },
      {
        kind: "callout",
        tone: "success",
        text: "When Readiness is green, you're ready. Open the cockpit and start the night.",
      },
      CONTACT_FOOTER,
    ],
  },
  {
    slug: "conducting-the-auction",
    title: "Conducting the auction: cockpit, undo, freeze, recovery",
    seoTitle: "Conducting the auction: cockpit, undo, recovery",
    summary:
      "Run auction night from the cockpit: call each player, take bids, mark SOLD, undo a mistake, pause the room, and recover when a device drops.",
    category: "auction",
    readMinutes: 7,
    updatedOn: "2026-12-05",
    blocks: [
      { kind: "heading", level: 2, text: "The cockpit" },
      {
        kind: "paragraph",
        text: "The cockpit is the auctioneer's control surface. You call a lot, watch bids arrive, and mark the result. The projector, owners' phones, and the public stage all follow the cockpit in real time from a single source of truth.",
      },
      { kind: "heading", level: 2, text: "When you need to undo" },
      {
        kind: "paragraph",
        text: "Called the wrong lot, or a SOLD that shouldn't have landed? Undo reverses it cleanly and the whole room updates. Undo is a high-trust action — it needs an owner-level grant, not just conduct — because it rewrites what happened.",
      },
      { kind: "heading", level: 2, text: "Freeze and recovery" },
      {
        kind: "list",
        items: [
          {
            // The quoted string "resuming shortly" existed in exactly one file
            // in the repository: this one. What the room actually shows is
            // "Paused — the clock is stopped" on the spectator panel and
            // "AUCTION PAUSED" on the ceremony stage. The capability is real;
            // the quotation was invented, and a quotation is a promise about
            // words on a screen.
            text: 'Pause the auction any time — spectators see a calm "Paused — the clock is stopped", and the stage reads AUCTION PAUSED. Nobody sees a broken screen.',
          },
          {
            text: "If a device drops, it reconnects to the exact state of the room. Nothing is missed, because the room's state is a server snapshot, not each screen's memory.",
          },
        ],
      },
      {
        kind: "callout",
        tone: "info",
        text: "When nobody bids, the big screen and the owners' phones say PASSED — never “unsold”. Only the organizer's own lists call it Unsold. Dignity is a rule, not a nicety.",
      },
      { kind: "heading", level: 2, text: "After the last lot" },
      {
        kind: "paragraph",
        text: "Complete the auction to close the night. The results — squads and spend — become available, and the settlement case can be opened on the Money page to work out what each team owes. The full record stays available as a ledger and a replay.",
      },
      CONTACT_FOOTER,
    ],
  },

  {
    // NEW. /seasons/{slug}/auction/board and .../overlay ship, are linked from
    // the cockpit's "Screens for the room" card, and were documented nowhere.
    // Both read the same spectator-safe snapshot as /spectate, both render with
    // no chrome, and both are noindex.
    slug: "screens-for-the-room",
    title: "Screens for the room: the venue board and the broadcast overlay",
    seoTitle: "Venue board and broadcast overlay for the room",
    summary: "Put the auction on a projector, and into your stream, with two chrome-free screens.",
    category: "auction",
    readMinutes: 3,
    updatedOn: "2026-08-03",
    blocks: [
      {
        kind: "paragraph",
        text: "Besides the cockpit you run the night from, the auction has two screens meant for everyone else in the hall. Both are fed by the same live snapshot as the cockpit, both show only what a spectator may see, and neither has any navigation on it — they are made to be left running.",
      },
      { kind: "heading", level: 2, text: "The venue board" },
      {
        kind: "paragraph",
        text: "The board is the projector screen: who is on the block, the current price, every team's purse and squad, the biggest buys and the last few sales. Open it on the laptop plugged into the projector and leave it alone for the night.",
      },
      { kind: "heading", level: 2, text: "The broadcast overlay" },
      {
        kind: "paragraph",
        text: "The overlay is a transparent lower-third built to be dropped into streaming software as a browser source, so it composites over your camera feed. You can put a sponsor's name on it when you copy the link.",
      },
      { kind: "heading", level: 2, text: "Getting the links" },
      {
        kind: "paragraph",
        text: "Both live under “Screens for the room” in the auction cockpit, with a copy button each — you open them somewhere else, on a projector laptop or in a streaming tool, so copy the address rather than clicking through.",
      },
      {
        kind: "callout",
        tone: "info",
        text: "Both screens follow the same rule as the spectator page: on a published season anyone with the link can open them, and on an unpublished one only your own organization can. Publish before the night if the projector laptop isn't signed in.",
      },
      CONTACT_FOOTER,
    ],
  },

  // --- Settlement ----------------------------------------------------------------------
  {
    slug: "money-after-the-gavel",
    title: "Money after the gavel: collections, waivers, closing the case",
    seoTitle: "Money after the auction: collections and waivers",
    summary:
      "After the auction: open the settlement case, record cash, UPI and bank payments as they come in, agree any waivers, and close the case.",
    category: "money",
    readMinutes: 6,
    updatedOn: "2026-12-05",
    blocks: [
      { kind: "heading", level: 2, text: "Opening the settlement case" },
      {
        kind: "paragraph",
        // money-panel.tsx: "Open the settlement case", basis select, "Open case".
        text: "Once the auction is complete, open the settlement case on the Money page and choose how dues are worked out: from what each team committed in the auction, from fixed amounts you enter, or nothing owed. Opening pins the auction log, and every obligation is computed from it — who owes what, to the rupee. You don't tally anything by hand.",
      },
      {
        kind: "callout",
        tone: "warning",
        text: "The money desk needs its own grant. Owning the organization is not enough — trusting someone with the books is a separate, deliberate act. Ask your organizer for the settlement grant if you can't see the desk.",
      },
      { kind: "heading", level: 2, text: "Recording collections" },
      {
        kind: "steps",
        items: [
          {
            text: "As owners pay — cash, UPI, or bank transfer — record each payment against their obligation.",
          },
          { text: "The balance updates live. Everyone sees the same numbers." },
        ],
      },
      { kind: "heading", level: 2, text: "Waivers and adjustments" },
      {
        kind: "paragraph",
        text: "Sometimes you agree to waive part of a due. Waivers and adjustments are high-trust actions reserved for a controller-level grant, and every one is recorded — the ledger always explains itself.",
      },
      { kind: "heading", level: 2, text: "Closing the case" },
      {
        kind: "paragraph",
        text: "When everything is collected or accounted for, settle the case, then close it. Closing produces an immutable evidence package and unlocks the closure ceremony — the moment the books are officially done.",
      },
      CONTACT_FOOTER,
    ],
  },

  // --- Financial operations ------------------------------------------------------------
  {
    slug: "receipts-and-exports",
    // This topic described a finance product we do not have yet: Tally exports,
    // invoice issuance, corrections, in-app delivery with downloads, and sealing
    // the fiscal year. Six of its eight claims were false — the title and summary
    // among them. Every one of those functions exists in the platform and is
    // reachable from no screen, so a reader could not have discovered the gap
    // except by trying and failing. Help that oversells is worse than no help:
    // it is read before the purchase and disproved after it. What follows is
    // what the finance workspace actually does today. Restore a claim here only
    // when a real operator can perform it from a real screen.
    title: "Receipts and your document register",
    summary: "Issue receipts, keep a sealed record, and check that it still reproduces.",
    category: "money",
    readMinutes: 4,
    updatedOn: "2026-09-03",
    blocks: [
      { kind: "heading", level: 2, text: "Declare your profile first" },
      {
        kind: "paragraph",
        text: "Financial operations start when your organization declares its financial profile — its legal name and tax posture — and opens a numbering series. That's what lets the platform number documents correctly and consistently. Until both exist, nothing can be issued.",
      },
      {
        kind: "paragraph",
        text: "Finance is a separate key from running competitions, and owning the club does not grant it. Someone with the Grants role has to give you a finance role before the workspace opens — until then it isn't there.",
      },
      { kind: "heading", level: 2, text: "Receipts" },
      {
        kind: "list",
        items: [
          {
            text: "A receipt records money that has arrived. It is issued after a settlement officer records the payment — the platform does not collect money for you.",
          },
          {
            text: "Once a payment is captured, the platform issues its receipt automatically — or you can issue one yourself from the finance workspace.",
          },
          {
            text: "Documents are numbered in an unbroken series per kind, per financial year, and sealed when issued. Nothing is edited after the fact.",
          },
        ],
      },
      { kind: "heading", level: 2, text: "What isn't here yet" },
      {
        kind: "list",
        items: [
          {
            text: "Tax invoices. If your organization is registered for GST, the platform will not issue a tax invoice rather than guess the tax split — so raise bills the way you do now.",
          },
          {
            // Name Tally explicitly even though we do not do it. This article
            // is the search hit for "tally export" (content.test.ts asserts it),
            // and someone who heard the word elsewhere deserves a straight
            // answer here rather than an empty result page.
            text: "Exports for your accountant, including Tally-compatible files, and downloadable or printable copies of a document.",
          },
          { text: "Sealing a financial year." },
        ],
      },
      { kind: "heading", level: 2, text: "Checking the record" },
      {
        kind: "paragraph",
        text: "Every issued document can be re-derived from the events behind it and compared against the seal taken when it was issued. The workspace shows you that verdict plainly, including when a document does not reproduce — which is the case worth knowing about.",
      },
      CONTACT_FOOTER,
    ],
  },
];

// --- Frequently asked questions --------------------------------------------------------

export interface FaqItem {
  readonly question: string;
  readonly answer: string;
}

export const FAQS: readonly FaqItem[] = [
  {
    question: "Do I need to install anything?",
    answer:
      "No. DesiAuction runs in your browser on any device — phone, laptop, or the projector on auction night.",
  },
  {
    question: "Do players need an email address?",
    answer:
      "To sign in themselves, they need the email address or mobile number the sign-in screen asks for: a one-time code goes to it, and there's no password to remember. Players without one can be imported into the season by the organizer.",
  },
  {
    question: "How much does it cost?",
    answer:
      "During beta, everything is free, with full features. Paid passes arrive at general availability — and tournaments started during beta stay free forever.",
  },
  {
    question: "Who can see the money?",
    answer:
      "Only people you explicitly grant the settlement or finance capability to. Owning an organization does not by itself grant access to its books — money authority is always a separate, deliberate grant.",
  },
  {
    question: "Can a bid be disputed?",
    answer:
      "Every bid is verified on the server before it counts, and lands on every screen at the same instant. There is one record of the night, and it is not editable after the fact except by an audited undo.",
  },
  {
    question: "What happens to my data if I stop using DesiAuction?",
    answer:
      // "records stay readable and exportable" claimed a general exporter that
      // no screen reaches: `exportRun`, `requestExport`, `buildExportArtifact`
      // and `ExportKind` have zero non-test hits in apps/web/src. What DOES
      // download today is the squad CSV (teams panel) and the fixtures CSV, so
      // the claim is scoped to those two.
      "Your data is never held hostage. Everything stays readable for as long as you have an account, squads and fixtures download as CSV, and financial ledgers are retained as immutable history. Exports for your accountant aren't built yet. See our Data Retention policy for details.",
  },
  {
    question: "Is there a refund if I change my mind?",
    answer:
      "When paid passes launch, you get a full refund until your auction goes live. After that the pass is consumed. Platform-fault abandonment is always refunded. See the Refund Policy.",
  },
];

export function helpArticlesIn(category: string): readonly HelpArticle[] {
  return HELP_ARTICLES.filter((article) => article.category === category);
}

export function helpArticle(slug: string): HelpArticle | undefined {
  return HELP_ARTICLES.find((article) => article.slug === slug);
}

export function helpCategory(slug: string): HelpCategory | undefined {
  return HELP_CATEGORIES.find((category) => category.slug === slug);
}
