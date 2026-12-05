import type { EmailNotificationKind } from "./catalogue";
import {
  LAYOUT_FIELDS,
  PLAIN_FIELDS,
  type EmailTemplateSpec,
  type LockedBlock,
  type MessageLanguage,
  type TemplateContent,
  type TemplateFields,
  type TemplateVariable,
} from "./email-templates";

/**
 * THE CODE DEFAULTS — every email's words, in English and Hindi.
 *
 * The English is lifted VERBATIM from the renderers it replaced (player-mail,
 * email-sender, email-changed-notice, the demo, review and support mailers,
 * `subjectFor`), and the parity test in apps/web renders each kind both ways
 * and compares the bytes — so moving the words here changed nothing anybody
 * receives. The Hindi is the simple spoken Hindi of a north-Indian club:
 * English words people actually use (टीम, नीलामी, रजिस्ट्रेशन, कोड) stay,
 * Sanskritised coinages do not.
 *
 * What is NOT here and never becomes wording: URLs (a button's destination is
 * the code's), the code block, the details tables and the finance document's
 * own text. And what the code writes per language into a variable — a sentence
 * whose grammar depends on the data — is marked `computed`.
 *
 * Keyed by `EmailNotificationKind`: a kind that sends email without an entry
 * here, or an entry for a kind that sends none, does not compile.
 */

const SUPPORT = "support@desiauction.in";

function layout(
  fields: Pick<TemplateFields, "subject" | "preheader" | "heading" | "paragraphs" | "footnote"> &
    Partial<Pick<TemplateFields, "after" | "actions">>,
): TemplateFields {
  return { after: [], actions: {}, ...fields };
}

function plain(subject: string, paragraphs: readonly string[]): TemplateFields {
  return { subject, preheader: "", heading: "", paragraphs, after: [], actions: {}, footnote: "" };
}

function one(fields: TemplateFields): TemplateContent {
  return { variants: { default: fields } };
}

function text(
  name: string,
  description: string,
  en: string,
  hi: string,
  extra: Partial<TemplateVariable> = {},
): TemplateVariable {
  return { name, description, sample: { en, hi }, ...extra };
}

function flag(name: string, description: string, sample = true): TemplateVariable {
  return { name, description, type: "flag", sample: { en: sample, hi: sample } };
}

const DEFAULT_VARIANT = [{ id: "default", label: "The email" }] as const;

// --- Shared variables ---------------------------------------------------------

const NAME = text("name", "The person's first name, as they gave it.", "Arjun", "अर्जुन");
const SEASON = text(
  "season",
  "The season's name.",
  "Malad Premier League 2026",
  "मलाड प्रीमियर लीग 2026",
);
const ORG = text(
  "orgName",
  "The club running the season.",
  "Malad Cricket Club",
  "मलाड क्रिकेट क्लब",
);
const TEAM = text("teamName", "The team's name.", "Cup Kings", "कप किंग्स");

// --- Locked blocks -------------------------------------------------------------

const IF_NOT_YOU: LockedBlock = {
  id: "if-not-you",
  field: "after",
  text: {
    en: `If it wasn't you, somebody may have reached your account. Write to ${SUPPORT} straight away from this address and we will help you get it back.`,
    hi: `अगर यह आपने नहीं किया, तो हो सकता है किसी और ने आपके अकाउंट तक पहुँच बना ली हो। तुरंत इसी पते से ${SUPPORT} पर लिखें, हम अकाउंट वापस पाने में आपकी मदद करेंगे।`,
  },
  why: "A security alert always tells the owner what to do if the change was not theirs.",
};

// --- Sign-in codes -------------------------------------------------------------

const CODE_EXPIRY = {
  login: {
    en: "It expires in 15 minutes.",
    hi: "यह 15 मिनट में खत्म हो जाएगा।",
  },
  signup: {
    en: "It expires in 15 minutes. Entering it creates your account on this address.",
    hi: "यह 15 मिनट में खत्म हो जाएगा। इसे डालते ही इस पते पर आपका अकाउंट बन जाएगा।",
  },
  email_change: {
    en: "Enter it on your account page to confirm this address. It expires in 15 minutes.",
    hi: "इस पते को पक्का करने के लिए इसे अपने अकाउंट पेज पर डालें। यह 15 मिनट में खत्म हो जाएगा।",
  },
  step_up: {
    en: "It expires in 10 minutes and cannot be used to sign in.",
    hi: "यह 10 मिनट में खत्म हो जाएगा और इससे साइन-इन नहीं किया जा सकता।",
  },
} as const;

const EMAIL_CODE: EmailTemplateSpec = {
  kind: "auth.email_code",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: [
    { id: "login", label: "Sign-in" },
    { id: "signup", label: "Sign-up" },
    { id: "email_change", label: "Confirm a new address" },
    { id: "step_up", label: "Confirm it's you (admin)" },
  ],
  actions: [],
  variables: [
    text(
      "code",
      "The six-digit code. It is also shown large, on its own, under the first paragraphs.",
      "482913",
      "482913",
      {
        required: true,
      },
    ),
  ],
  locked: (["login", "signup", "email_change", "step_up"] as const).map((variant) => ({
    id: `expiry-${variant}`,
    field: "after" as const,
    variants: [variant],
    text: CODE_EXPIRY[variant],
    why: "Says how long the code lasts. The code itself is always shown, large, under the opening paragraphs.",
  })),
  note: "Sign-in codes are never switched off. No links are ever added to these mails — a typed code cannot be followed out of a forwarded message.",
  defaults: {
    en: {
      variants: {
        // The code LEADS the subject: the lock screen shows it, and Gmail
        // offers "Copy code" — the person never has to open the mail at all.
        login: layout({
          subject: "{{code}} is your DesiAuction sign-in code",
          preheader: "It works for 15 minutes. DesiAuction will never ask you for it.",
          heading: "Your sign-in code",
          paragraphs: ["Enter this code on the DesiAuction sign-in page to continue."],
          after: [
            CODE_EXPIRY.login.en,
            // Not "ignore this" (that is advice for spam): somebody knows their
            // address, and the account is safe only while the code stays theirs.
            "Did not try to sign in? Someone entered your address on our sign-in page. Your account is safe as long as you do not share this code, and DesiAuction will never call or message you to ask for it.",
          ],
          footnote:
            "You received this because this address was entered on the DesiAuction sign-in page.",
        }),
        signup: layout({
          subject: "{{code}} is your DesiAuction sign-up code",
          preheader: "Enter it to finish creating your account. It works for 15 minutes.",
          heading: "Welcome to DesiAuction",
          paragraphs: ["Enter this code to finish creating your account."],
          after: [
            CODE_EXPIRY.signup.en,
            "Didn't ask for this? You can ignore this email. Nothing is created until the code is entered.",
          ],
          footnote:
            "You received this because this address was entered on the DesiAuction sign-up page.",
        }),
        email_change: layout({
          subject: "{{code}} is your code to confirm this email",
          preheader: "Enter it on your DesiAuction account page. It works for 15 minutes.",
          heading: "Confirm your email",
          paragraphs: ["Use this code to add this address to your DesiAuction account."],
          after: [
            CODE_EXPIRY.email_change.en,
            "Didn't ask for this? You can ignore this email. The address is only added when the code is entered.",
          ],
          footnote: "You received this because this address was added to a DesiAuction account.",
        }),
        // A risky admin act asks for a fresh code (AC-1). It proves presence
        // and nothing else — the line under the code says it cannot sign in.
        step_up: layout({
          subject: "{{code}} is your code to confirm it's you",
          preheader: "Enter it in DesiAuction admin to continue. It works for 10 minutes.",
          heading: "Confirm it's you",
          paragraphs: ["Enter this code in DesiAuction to confirm an admin action."],
          after: [
            CODE_EXPIRY.step_up.en,
            "Didn't ask for this? Someone signed in as you may be trying an admin action. Sign out of every device from your account page and tell support.",
          ],
          footnote: "You received this because an admin action was started on your account.",
        }),
      },
    },
    hi: {
      variants: {
        login: layout({
          subject: "{{code}} आपका DesiAuction साइन-इन कोड है",
          preheader: "यह 15 मिनट तक चलेगा। DesiAuction कभी भी आपसे यह कोड नहीं माँगेगा।",
          heading: "आपका साइन-इन कोड",
          paragraphs: ["आगे बढ़ने के लिए यह कोड DesiAuction के साइन-इन पेज पर डालें।"],
          after: [
            CODE_EXPIRY.login.hi,
            "आपने साइन-इन की कोशिश नहीं की? किसी ने हमारे साइन-इन पेज पर आपका पता डाला है। जब तक आप यह कोड किसी को नहीं बताते, आपका अकाउंट सुरक्षित है, और DesiAuction कभी फ़ोन या मैसेज करके यह कोड नहीं माँगेगा।",
          ],
          footnote: "आपको यह इसलिए मिला क्योंकि DesiAuction के साइन-इन पेज पर यह पता डाला गया था।",
        }),
        signup: layout({
          subject: "{{code}} आपका DesiAuction साइन-अप कोड है",
          preheader: "अकाउंट बनाने के लिए इसे डालें। यह 15 मिनट तक चलेगा।",
          heading: "DesiAuction में आपका स्वागत है",
          paragraphs: ["अपना अकाउंट बनाने के लिए यह कोड डालें।"],
          after: [
            CODE_EXPIRY.signup.hi,
            "आपने यह नहीं माँगा? इस ईमेल को अनदेखा करें। कोड डाले बिना कुछ नहीं बनेगा।",
          ],
          footnote: "आपको यह इसलिए मिला क्योंकि DesiAuction के साइन-अप पेज पर यह पता डाला गया था।",
        }),
        email_change: layout({
          subject: "{{code}} — अपना ईमेल पक्का करने का कोड",
          preheader: "इसे अपने DesiAuction अकाउंट पेज पर डालें। यह 15 मिनट तक चलेगा।",
          heading: "अपना ईमेल पक्का करें",
          paragraphs: ["इस पते को अपने DesiAuction अकाउंट में जोड़ने के लिए यह कोड इस्तेमाल करें।"],
          after: [
            CODE_EXPIRY.email_change.hi,
            "आपने यह नहीं माँगा? इस ईमेल को अनदेखा करें। कोड डाले बिना यह पता नहीं जुड़ेगा।",
          ],
          footnote: "आपको यह इसलिए मिला क्योंकि यह पता एक DesiAuction अकाउंट में जोड़ा गया था।",
        }),
        step_up: layout({
          subject: "{{code}} — यह आप ही हैं, पक्का करने का कोड",
          preheader: "आगे बढ़ने के लिए इसे DesiAuction एडमिन में डालें। यह 10 मिनट तक चलेगा।",
          heading: "पक्का करें कि यह आप हैं",
          paragraphs: ["एडमिन काम पक्का करने के लिए यह कोड DesiAuction में डालें।"],
          after: [
            CODE_EXPIRY.step_up.hi,
            "आपने यह नहीं माँगा? हो सकता है आपके नाम से साइन-इन किया कोई व्यक्ति एडमिन काम करने की कोशिश कर रहा हो। अकाउंट पेज से सभी डिवाइस से साइन-आउट करें और सपोर्ट को बताएँ।",
          ],
          footnote: "आपको यह इसलिए मिला क्योंकि आपके अकाउंट पर एक एडमिन काम शुरू किया गया था।",
        }),
      },
    },
  },
};

// --- Security alerts -------------------------------------------------------------

const HELP = [{ id: "help", description: "The support page." }] as const;

const PHONE_CHANGED: EmailTemplateSpec = {
  kind: "security.phone_changed",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: HELP,
  variables: [
    text(
      "last4",
      "The last four digits of the new number — never the whole number.",
      "4321",
      "4321",
      {
        required: true,
      },
    ),
  ],
  locked: [IF_NOT_YOU],
  defaults: {
    en: one(
      layout({
        subject: "Your DesiAuction mobile number was changed",
        preheader: "It now ends in {{last4}}. If this wasn't you, write to us right away.",
        heading: "Your mobile number was changed",
        paragraphs: [
          "The mobile number on your DesiAuction account now ends in {{last4}}. Sign-in codes and texts go there from now on, and every other device was signed out.",
          "If that was you, there's nothing to do.",
        ],
        after: [IF_NOT_YOU.text.en],
        actions: { help: "Get help" },
        footnote:
          "You received this because this is the verified email on a DesiAuction account whose mobile number just changed.",
      }),
    ),
    hi: one(
      layout({
        subject: "आपका DesiAuction मोबाइल नंबर बदल दिया गया है",
        preheader: "अब यह {{last4}} पर खत्म होता है। अगर यह आपने नहीं किया, तो तुरंत हमें लिखें।",
        heading: "आपका मोबाइल नंबर बदल दिया गया है",
        paragraphs: [
          "आपके DesiAuction अकाउंट का मोबाइल नंबर बदलकर {{last4}} पर खत्म होने वाला नंबर कर दिया गया है। अब साइन-इन कोड और मैसेज उसी नंबर पर जाएँगे, और बाकी सभी डिवाइस से साइन आउट कर दिया गया है।",
          "अगर यह आपने किया है, तो कुछ करने की ज़रूरत नहीं है।",
        ],
        after: [IF_NOT_YOU.text.hi],
        actions: { help: "मदद लें" },
        footnote:
          "आपको यह इसलिए मिला क्योंकि यह उस DesiAuction अकाउंट का पक्का ईमेल है जिसका मोबाइल नंबर अभी बदला गया है।",
      }),
    ),
  },
};

const EMAIL_CHANGED: EmailTemplateSpec = {
  kind: "security.email_changed",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: HELP,
  variables: [
    text(
      "maskedEmail",
      "The new sign-in address, masked (a•••@example.com) — never in full.",
      "a•••@example.com",
      "a•••@example.com",
      { required: true },
    ),
  ],
  locked: [IF_NOT_YOU],
  defaults: {
    en: one(
      layout({
        subject: "Your DesiAuction sign-in email was changed",
        preheader:
          "It now signs in with {{maskedEmail}}. If this wasn't you, write to us right away.",
        heading: "Your sign-in email was changed",
        paragraphs: [
          "The DesiAuction account that used this address now signs in with {{maskedEmail}}. Codes and account mail go there from now on, and every other device was signed out.",
          "If that was you, there's nothing to do.",
        ],
        after: [IF_NOT_YOU.text.en],
        actions: { help: "Get help" },
        footnote:
          "You received this because this address was the sign-in email on a DesiAuction account until a moment ago.",
      }),
    ),
    hi: one(
      layout({
        subject: "आपका DesiAuction साइन-इन ईमेल बदल दिया गया है",
        preheader:
          "अब यह {{maskedEmail}} से साइन इन होता है। अगर यह आपने नहीं किया, तो तुरंत हमें लिखें।",
        heading: "आपका साइन-इन ईमेल बदल दिया गया है",
        paragraphs: [
          "जो DesiAuction अकाउंट इस पते से चलता था, वह अब {{maskedEmail}} से साइन इन होता है। अब कोड और अकाउंट के मेल वहीं जाएँगे, और बाकी सभी डिवाइस से साइन आउट कर दिया गया है।",
          "अगर यह आपने किया है, तो कुछ करने की ज़रूरत नहीं है।",
        ],
        after: [IF_NOT_YOU.text.hi],
        actions: { help: "मदद लें" },
        footnote:
          "आपको यह इसलिए मिला क्योंकि कुछ देर पहले तक यही पता एक DesiAuction अकाउंट का साइन-इन ईमेल था।",
      }),
    ),
  },
};

// --- Changes made by DesiAuction support (AC-1.2) ------------------------------

/*
 * Every change a platform operator makes to somebody's account is told to that
 * person, with the operator's written reason, in one mail per act. Never a link
 * to sign in and never a code: a forwarded copy must be harmless.
 */
const ADMIN_ACTION_VARIANTS = [
  { id: "invited", label: "Invited to a role (before their first sign-in)" },
  { id: "role_granted", label: "Given a role" },
  { id: "role_revoked", label: "A role taken away" },
  { id: "suspended", label: "Account suspended" },
  { id: "unsuspended", label: "Suspension lifted" },
  { id: "signed_out", label: "Signed out of every device" },
] as const;

const ROLE = text("role", "The platform role, in words.", "Support desk", "सपोर्ट डेस्क");
const REASON_VAR = text(
  "reason",
  "The operator's reason, as they wrote it.",
  "Helping with problem reports this month",
  "इस महीने समस्या रिपोर्ट में मदद के लिए",
  { required: true },
);

const ADMIN_FOOTNOTE = {
  en: "You received this because DesiAuction support changed something on your account.",
  hi: "आपको यह इसलिए मिला क्योंकि DesiAuction सपोर्ट ने आपके अकाउंट में कुछ बदला है।",
};

const ADMIN_ACTION: EmailTemplateSpec = {
  kind: "security.admin_action",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: ADMIN_ACTION_VARIANTS,
  actions: HELP,
  variables: [NAME, ROLE, REASON_VAR],
  locked: [],
  note: "Sent to the person an admin action was about, with the operator's reason. No sign-in link or code is ever added.",
  defaults: {
    en: {
      variants: {
        invited: layout({
          subject: "You've been given {{role}} on DesiAuction",
          preheader: "Sign in at desiauction.in with this address to start.",
          heading: "Welcome to the DesiAuction team",
          paragraphs: [
            "Hi {{name}}, you've been given {{role}} on DesiAuction. Reason: {{reason}}",
            "Sign in at desiauction.in with this email address — it is waiting for you. The invitation lasts 14 days.",
          ],
          after: [],
          actions: { help: "Get help" },
          footnote: ADMIN_FOOTNOTE.en,
        }),
        role_granted: layout({
          subject: "You now have {{role}} on DesiAuction",
          preheader: "It is on your account now.",
          heading: "You've been given {{role}}",
          paragraphs: [
            "Hi {{name}}, {{role}} was added to your DesiAuction account. Reason: {{reason}}",
          ],
          after: [],
          actions: { help: "Get help" },
          footnote: ADMIN_FOOTNOTE.en,
        }),
        role_revoked: layout({
          subject: "{{role}} was removed from your DesiAuction account",
          preheader: "Nothing else on your account changed.",
          heading: "{{role}} was removed",
          paragraphs: [
            "Hi {{name}}, {{role}} was removed from your DesiAuction account. Reason: {{reason}}",
            "Nothing else on your account changed.",
          ],
          after: [],
          actions: { help: "Get help" },
          footnote: ADMIN_FOOTNOTE.en,
        }),
        suspended: layout({
          subject: "Your DesiAuction account is suspended",
          preheader: "You've been signed out everywhere.",
          heading: "Your account is suspended",
          paragraphs: [
            "Hi {{name}}, DesiAuction support suspended your account and signed it out of every device. Reason: {{reason}}",
            "Your clubs, seasons and records are kept exactly as they are. If you think this is a mistake, reply to this email.",
          ],
          after: [],
          actions: { help: "Get help" },
          footnote: ADMIN_FOOTNOTE.en,
        }),
        unsuspended: layout({
          subject: "Your DesiAuction account is open again",
          preheader: "You can sign in again.",
          heading: "Your account is open again",
          paragraphs: [
            "Hi {{name}}, the suspension on your DesiAuction account was lifted, and everything is as you left it. Reason: {{reason}}",
          ],
          after: [],
          actions: { help: "Get help" },
          footnote: ADMIN_FOOTNOTE.en,
        }),
        signed_out: layout({
          subject: "You were signed out of DesiAuction on every device",
          preheader: "Sign in again whenever you're ready.",
          heading: "Signed out everywhere",
          paragraphs: [
            "Hi {{name}}, DesiAuction support signed your account out of every device. Reason: {{reason}}",
            "Sign in again with your usual phone or email whenever you're ready.",
          ],
          after: [],
          actions: { help: "Get help" },
          footnote: ADMIN_FOOTNOTE.en,
        }),
      },
    },
    hi: {
      variants: {
        invited: layout({
          subject: "आपको DesiAuction पर {{role}} दिया गया है",
          preheader: "शुरू करने के लिए इसी पते से desiauction.in पर साइन इन करें।",
          heading: "DesiAuction टीम में आपका स्वागत है",
          paragraphs: [
            "नमस्ते {{name}}, आपको DesiAuction पर {{role}} दिया गया है। कारण: {{reason}}",
            "इसी ईमेल पते से desiauction.in पर साइन इन करें — यह आपका इंतज़ार कर रहा है। यह न्योता 14 दिन तक चलेगा।",
          ],
          after: [],
          actions: { help: "मदद लें" },
          footnote: ADMIN_FOOTNOTE.hi,
        }),
        role_granted: layout({
          subject: "अब आपके पास DesiAuction पर {{role}} है",
          preheader: "यह अब आपके अकाउंट में है।",
          heading: "आपको {{role}} दिया गया है",
          paragraphs: [
            "नमस्ते {{name}}, आपके DesiAuction अकाउंट में {{role}} जोड़ा गया है। कारण: {{reason}}",
          ],
          after: [],
          actions: { help: "मदद लें" },
          footnote: ADMIN_FOOTNOTE.hi,
        }),
        role_revoked: layout({
          subject: "आपके DesiAuction अकाउंट से {{role}} हटा दिया गया",
          preheader: "आपके अकाउंट में और कुछ नहीं बदला।",
          heading: "{{role}} हटा दिया गया",
          paragraphs: [
            "नमस्ते {{name}}, आपके DesiAuction अकाउंट से {{role}} हटा दिया गया है। कारण: {{reason}}",
            "आपके अकाउंट में और कुछ नहीं बदला।",
          ],
          after: [],
          actions: { help: "मदद लें" },
          footnote: ADMIN_FOOTNOTE.hi,
        }),
        suspended: layout({
          subject: "आपका DesiAuction अकाउंट निलंबित कर दिया गया है",
          preheader: "आपको सभी डिवाइस से साइन आउट कर दिया गया है।",
          heading: "आपका अकाउंट निलंबित है",
          paragraphs: [
            "नमस्ते {{name}}, DesiAuction सपोर्ट ने आपका अकाउंट निलंबित किया है और सभी डिवाइस से साइन आउट कर दिया है। कारण: {{reason}}",
            "आपके क्लब, सीज़न और रिकॉर्ड जैसे थे वैसे ही रखे गए हैं। अगर आपको लगता है कि यह ग़लती है, तो इस ईमेल का जवाब दें।",
          ],
          after: [],
          actions: { help: "मदद लें" },
          footnote: ADMIN_FOOTNOTE.hi,
        }),
        unsuspended: layout({
          subject: "आपका DesiAuction अकाउंट फिर से खुल गया है",
          preheader: "आप फिर से साइन इन कर सकते हैं।",
          heading: "आपका अकाउंट फिर से खुल गया है",
          paragraphs: [
            "नमस्ते {{name}}, आपके DesiAuction अकाउंट का निलंबन हटा दिया गया है, और सब कुछ वैसा ही है जैसा आपने छोड़ा था। कारण: {{reason}}",
          ],
          after: [],
          actions: { help: "मदद लें" },
          footnote: ADMIN_FOOTNOTE.hi,
        }),
        signed_out: layout({
          subject: "आपको सभी डिवाइस पर DesiAuction से साइन आउट कर दिया गया",
          preheader: "जब चाहें फिर से साइन इन करें।",
          heading: "हर जगह से साइन आउट",
          paragraphs: [
            "नमस्ते {{name}}, DesiAuction सपोर्ट ने आपके अकाउंट को सभी डिवाइस से साइन आउट कर दिया है। कारण: {{reason}}",
            "जब चाहें अपने सामान्य फ़ोन या ईमेल से फिर से साइन इन करें।",
          ],
          after: [],
          actions: { help: "मदद लें" },
          footnote: ADMIN_FOOTNOTE.hi,
        }),
      },
    },
  },
};

// --- Registration decisions ------------------------------------------------------

// "Manage emails" in the footer (email v2) is where these are switched off, so
// the footnote says only why — and no longer names an English switch inside a
// Hindi mail.
const REGISTRATION_FOOTNOTE = {
  en: "You received this because you registered for {{season}}.",
  hi: "आपको यह इसलिए मिला क्योंकि आपने {{season}} के लिए रजिस्टर किया था।",
};

const REGISTRATION_ACTION = { en: "See your registration", hi: "अपना रजिस्ट्रेशन देखें" };

function decision(
  kind: EmailNotificationKind,
  words: Record<MessageLanguage, { subject: string; heading: string; lines: readonly string[] }>,
  extra: readonly TemplateVariable[] = [],
): EmailTemplateSpec {
  const build = (language: MessageLanguage) => {
    const chosen = words[language];
    return one(
      layout({
        subject: chosen.subject,
        preheader: chosen.lines[0] ?? chosen.heading,
        heading: chosen.heading,
        paragraphs: [language === "en" ? "Hi {{name}}," : "नमस्ते {{name}},", ...chosen.lines],
        actions: { registration: REGISTRATION_ACTION[language] },
        footnote: REGISTRATION_FOOTNOTE[language],
      }),
    );
  };
  return {
    kind,
    format: "layout",
    editable: true,
    editableFields: LAYOUT_FIELDS,
    languages: ["en", "hi"],
    variants: DEFAULT_VARIANT,
    actions: [
      { id: "registration", description: "The player's registration page for this season." },
    ],
    variables: [NAME, SEASON, ORG, ...extra],
    locked: [],
    defaults: { en: build("en"), hi: build("hi") },
  };
}

/**
 * "WE'VE GOT YOUR REGISTRATION" — the first mail a player ever gets from us
 * (email programme PR4). Sent only when the player registered THEMSELVES: an
 * organizer adding a player, or an import, is not the player's moment.
 * What they sent is a details table the code writes (role and every answer the
 * sport asked for); the club band and the tracker are the code's too.
 */
const RECEIVED: EmailTemplateSpec = {
  kind: "registration.received",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [{ id: "registration", description: "The player's registration page for this season." }],
  variables: [NAME, SEASON, ORG],
  locked: [],
  defaults: {
    en: one(
      layout({
        subject: "You're registered for {{season}}",
        preheader: "{{orgName}} reviews every registration. Here's what you sent them.",
        heading: "We've got your registration",
        paragraphs: [
          "Hi {{name}},",
          "Thanks for registering for {{season}}. {{orgName}} reviews every player before auction day, and we'll email you as soon as they decide.",
        ],
        after: [
          "Spotted a mistake? Ask {{orgName}} to correct it — organizers can edit any registration.",
        ],
        actions: { registration: REGISTRATION_ACTION.en },
        footnote: REGISTRATION_FOOTNOTE.en,
      }),
    ),
    hi: one(
      layout({
        subject: "{{season}} के लिए आपका रजिस्ट्रेशन हो गया",
        preheader: "{{orgName}} हर रजिस्ट्रेशन देखता है। आपने जो भेजा, वह नीचे है।",
        heading: "आपका रजिस्ट्रेशन हमें मिल गया",
        paragraphs: [
          "नमस्ते {{name}},",
          "{{season}} के लिए रजिस्टर करने का धन्यवाद। {{orgName}} नीलामी से पहले हर खिलाड़ी को देखता है — फ़ैसला होते ही हम आपको ईमेल करेंगे।",
        ],
        after: [
          "कुछ ग़लत दिखा? {{orgName}} से ठीक करने को कहें — आयोजक किसी भी रजिस्ट्रेशन को बदल सकते हैं।",
        ],
        actions: { registration: REGISTRATION_ACTION.hi },
        footnote: REGISTRATION_FOOTNOTE.hi,
      }),
    ),
  },
};

// --- The season ------------------------------------------------------------------

const SEASON_ACTION = { id: "season", description: "The player's home, with the season on it." };
const SEE_SEASON = { en: "See your season", hi: "अपना सीज़न देखें" };

// --- Auction night: set, moved, cleared (email programme PR6) ------------------

const AUCTION_WHEN = text(
  "when",
  'When auction night starts, in IST ("Sat 4 Oct, 8:00 pm IST").',
  "Sun 4 Oct, 8:00 pm IST",
  "रवि, 4 अक्टू॰, 8:00 pm IST",
  { computed: true, whenEmpty: "drop" },
);
const PREVIOUS = text(
  "previous",
  "The time it was before — only when it moved.",
  "Sat 3 Oct, 7:00 pm IST",
  "शनि, 3 अक्टू॰, 7:00 pm IST",
  { computed: true, whenEmpty: "drop" },
);
const OWNER_TEAM = text(
  "teamName",
  "The team an OWNER bids for — empty for a player, and the owner line is left out.",
  "Cup Kings",
  "कप किंग्स",
  { whenEmpty: "drop" },
);
// The preview shows the OWNER's mail (teamName filled, this off): a real send
// carries one line or the other, never both.
const IF_PLAYER = flag("ifPlayer", "On for a pool player: shows the player's line.", false);

const SCHEDULE_FOOTNOTE = {
  en: "You received this because you're in the {{season}} auction.",
  hi: "आपको यह इसलिए मिला क्योंकि आप {{season}} की नीलामी में हैं।",
};
const OWNER_LINE = {
  en: "You're bidding for {{teamName}}. Open your owner room a few minutes early on the night, so your paddle is ready for the first player.",
  hi: "आप {{teamName}} के लिए बोली लगा रहे हैं। उस रात अपना ओनर रूम कुछ मिनट पहले खोल लें, ताकि पहले खिलाड़ी के आते ही आपका पैडल तैयार हो।",
};
const PLAYER_LINE = {
  en: "{{ifPlayer}}You're in the player pool. Watch it live on DesiAuction and see which team buys you.",
  hi: "{{ifPlayer}}आप खिलाड़ियों की सूची में हैं। DesiAuction पर लाइव देखें कि कौन-सी टीम आपको ख़रीदती है।",
};

const AUCTION_SCHEDULE: EmailTemplateSpec = {
  kind: "auction.schedule",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: [
    { id: "set", label: "Time set" },
    { id: "moved", label: "Time changed" },
    { id: "cleared", label: "Time taken off" },
  ],
  actions: [
    { id: "season", description: "The owner's auction room, or the player's season page." },
  ],
  variables: [NAME, SEASON, ORG, AUCTION_WHEN, PREVIOUS, OWNER_TEAM, IF_PLAYER],
  locked: [],
  note: "Held ten minutes before it goes; a newer change replaces a notice still waiting, so a corrected typo sends one mail.",
  defaults: {
    en: {
      variants: {
        set: layout({
          subject: "{{season}} auction: {{when}}",
          preheader: "Save the date — {{orgName}} has set auction night.",
          heading: "Auction night is set",
          paragraphs: ["Hi {{name}},", "{{orgName}} has set the {{season}} auction for {{when}}."],
          after: [OWNER_LINE.en, PLAYER_LINE.en],
          actions: { season: "See the season" },
          footnote: SCHEDULE_FOOTNOTE.en,
        }),
        moved: layout({
          subject: "New time: the {{season}} auction is now {{when}}",
          preheader: "It was {{previous}}. Please update your calendar.",
          heading: "The auction has moved",
          paragraphs: [
            "Hi {{name}},",
            "{{orgName}} has moved the {{season}} auction. It was {{previous}}; it's now {{when}}.",
          ],
          after: [OWNER_LINE.en, PLAYER_LINE.en],
          actions: { season: "See the season" },
          footnote: SCHEDULE_FOOTNOTE.en,
        }),
        cleared: layout({
          subject: "{{season}} auction: new time to follow",
          preheader: "{{orgName}} will share the new time soon.",
          heading: "The auction time is off for now",
          paragraphs: [
            "Hi {{name}},",
            "{{orgName}} has taken the time off the {{season}} auction for now. We'll email you as soon as a new time is set.",
          ],
          actions: { season: "See the season" },
          footnote: SCHEDULE_FOOTNOTE.en,
        }),
      },
    },
    hi: {
      variants: {
        set: layout({
          subject: "{{season}} की नीलामी: {{when}}",
          preheader: "तारीख़ नोट कर लें — {{orgName}} ने नीलामी की रात तय कर दी है।",
          heading: "नीलामी की रात तय हो गई",
          paragraphs: [
            "नमस्ते {{name}},",
            "{{orgName}} ने {{season}} की नीलामी {{when}} के लिए तय की है।",
          ],
          after: [OWNER_LINE.hi, PLAYER_LINE.hi],
          actions: { season: "सीज़न देखें" },
          footnote: SCHEDULE_FOOTNOTE.hi,
        }),
        moved: layout({
          subject: "नया समय: {{season}} की नीलामी अब {{when}}",
          preheader: "पहले यह {{previous}} थी। कृपया अपना कैलेंडर बदल लें।",
          heading: "नीलामी का समय बदल गया",
          paragraphs: [
            "नमस्ते {{name}},",
            "{{orgName}} ने {{season}} की नीलामी का समय बदल दिया है। पहले यह {{previous}} थी; अब {{when}} है।",
          ],
          after: [OWNER_LINE.hi, PLAYER_LINE.hi],
          actions: { season: "सीज़न देखें" },
          footnote: SCHEDULE_FOOTNOTE.hi,
        }),
        cleared: layout({
          subject: "{{season}} की नीलामी: नया समय जल्द",
          preheader: "{{orgName}} जल्द ही नया समय बताएगा।",
          heading: "नीलामी का समय अभी तय नहीं है",
          paragraphs: [
            "नमस्ते {{name}},",
            "{{orgName}} ने अभी के लिए {{season}} की नीलामी का समय हटा दिया है। नया समय तय होते ही हम आपको ईमेल करेंगे।",
          ],
          actions: { season: "सीज़न देखें" },
          footnote: SCHEDULE_FOOTNOTE.hi,
        }),
      },
    },
  },
};

// --- Team owners: the invitation, and "every team has its owner" (PR7) ----------

const INVITER = text(
  "inviterName",
  "The organizer who sent the invitation.",
  "Priya Shah",
  "प्रिया शाह",
);
const LINK_ONLY_YOURS: LockedBlock = {
  id: "link-only-yours",
  field: "after",
  text: {
    en: "This link is yours alone. Whoever opens it becomes the owner, so please don't forward it. It works once, for 7 days.",
    hi: "यह लिंक सिर्फ़ आपके लिए है। जो भी इसे खोलेगा वही मालिक बन जाएगा, इसलिए इसे आगे न भेजें। यह एक बार, 7 दिन तक चलेगा।",
  },
  why: "The invitation link IS the ownership: the reader must be told not to pass it on.",
};

const OWNER_INVITE: EmailTemplateSpec = {
  kind: "owner.invite",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [{ id: "accept", description: "The one-time invitation link." }],
  variables: [SEASON, ORG, TEAM, INVITER],
  locked: [LINK_ONLY_YOURS],
  note: "Sent direct, never queued: the link in it is the ownership, and no copy of it is kept.",
  defaults: {
    en: one(
      layout({
        subject: "{{orgName}} invites you to own {{teamName}}",
        preheader: "Accept to bid for {{teamName}} in the {{season}} auction.",
        heading: "You're invited to own {{teamName}}",
        paragraphs: [
          "Hello,",
          "{{inviterName}} from {{orgName}} has invited you to be the owner of {{teamName}} in {{season}}. As owner, you bid for players on auction night and build the squad, from your own phone.",
        ],
        after: [LINK_ONLY_YOURS.text.en],
        actions: { accept: "Accept the invitation" },
        footnote:
          "You received this because {{orgName}} entered this address to invite a team owner.",
      }),
    ),
    hi: one(
      layout({
        subject: "{{orgName}} ने आपको {{teamName}} का मालिक बनने के लिए बुलाया है",
        preheader: "{{season}} की नीलामी में {{teamName}} के लिए बोली लगाने को स्वीकार करें।",
        heading: "आपको {{teamName}} का मालिक बनने का न्योता है",
        paragraphs: [
          "नमस्ते,",
          "{{orgName}} से {{inviterName}} ने आपको {{season}} में {{teamName}} का मालिक बनने के लिए बुलाया है। मालिक के तौर पर आप नीलामी की रात अपने फ़ोन से खिलाड़ियों पर बोली लगाते हैं और टीम बनाते हैं।",
        ],
        after: [LINK_ONLY_YOURS.text.hi],
        actions: { accept: "न्योता स्वीकार करें" },
        footnote:
          "आपको यह इसलिए मिला क्योंकि {{orgName}} ने टीम मालिक को बुलाने के लिए यह पता डाला।",
      }),
    ),
  },
};

const OWNERS_READY: EmailTemplateSpec = {
  kind: "auction.owners_ready",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [{ id: "room", description: "The season's auction setup and room." }],
  variables: [
    NAME,
    SEASON,
    text("teamCount", "How many teams — all of them now owned.", "3", "3", { computed: true }),
    flag("ifNoTime", "On when auction night has no time yet: shows the nudge to set one.", false),
  ],
  locked: [],
  defaults: {
    en: one(
      layout({
        subject: "All {{teamCount}} owners are in for {{season}}",
        preheader: "Every team has its owner. Auction night can go ahead.",
        heading: "Every team has its owner",
        paragraphs: [
          "Hi {{name}},",
          "All {{teamCount}} teams in {{season}} now have an owner. Here's who is bidding for whom:",
        ],
        after: [
          "{{ifNoTime}}Auction night doesn't have a time yet. Set it on the auction page, and every owner and player gets it by email.",
          "Next: grant each owner their paddle, so they can claim it in the live room.",
        ],
        actions: { room: "Open the auction" },
        footnote: "You received this because you run {{season}} on DesiAuction.",
      }),
    ),
    hi: one(
      layout({
        subject: "{{season}} के सभी {{teamCount}} मालिक जुड़ गए",
        preheader: "हर टीम का मालिक तय हो गया। नीलामी की रात आगे बढ़ सकती है।",
        heading: "हर टीम का मालिक तय हो गया",
        paragraphs: [
          "नमस्ते {{name}},",
          "{{season}} की सभी {{teamCount}} टीमों का अब एक मालिक है। कौन किसके लिए बोली लगा रहा है:",
        ],
        after: [
          "{{ifNoTime}}नीलामी की रात का अभी कोई समय तय नहीं है। इसे नीलामी पेज पर तय करें, और हर मालिक और खिलाड़ी को ईमेल से मिल जाएगा।",
          "आगे: हर मालिक को उसका पैडल दें, ताकि वे लाइव रूम में उसे ले सकें।",
        ],
        actions: { room: "नीलामी खोलें" },
        footnote: "आपको यह इसलिए मिला क्योंकि आप DesiAuction पर {{season}} चलाते हैं।",
      }),
    ),
  },
};

// --- The day before auction night (email programme PR8) ------------------------

const REMINDER_FOOTNOTE = {
  en: "You received this because you're in the {{season}} auction.",
  hi: "आपको यह इसलिए मिला क्योंकि आप {{season}} की नीलामी में हैं।",
};

const AUCTION_REMINDER: EmailTemplateSpec = {
  kind: "auction.reminder",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: [
    { id: "owner", label: "Team owner" },
    { id: "player", label: "Pool player" },
    { id: "organizer", label: "Organizer (readiness)" },
  ],
  actions: [
    { id: "open", description: "The owner's room, the live broadcast, or the auction setup." },
  ],
  variables: [
    NAME,
    SEASON,
    ORG,
    text(
      "when",
      'When it starts, in IST ("Sun 4 Oct, 8:00 pm IST").',
      "Sun 4 Oct, 8:00 pm IST",
      "रवि, 4 अक्टू॰, 8:00 pm IST",
      { computed: true },
    ),
    text("teamName", "The owner's team.", "Cup Kings", "कप किंग्स", { whenEmpty: "drop" }),
    text(
      "gapLine",
      'For organizers: what is still missing, written by DesiAuction ("2 owners haven\'t joined yet"). Empty when the room is ready.',
      "2 owners haven't joined yet — resend their links from the auction page.",
      "2 मालिक अभी जुड़े नहीं हैं — नीलामी पेज से उन्हें लिंक दोबारा भेजें।",
      { computed: true, whenEmpty: "drop" },
    ),
  ],
  locked: [],
  defaults: {
    en: {
      variants: {
        owner: layout({
          subject: "Tomorrow: the {{season}} auction, {{when}}",
          preheader: "You're bidding for {{teamName}}. Open your owner room a few minutes early.",
          heading: "Your auction is tomorrow",
          paragraphs: [
            "Hi {{name}},",
            "The {{season}} auction starts {{when}}. You're bidding for {{teamName}} — open your owner room a few minutes early so your paddle is ready for the first player.",
          ],
          after: [
            "It works on a phone or a laptop. Keep your phone charged and on Wi-Fi if you can.",
          ],
          actions: { open: "Open your owner room" },
          footnote: REMINDER_FOOTNOTE.en,
        }),
        player: layout({
          subject: "Tomorrow: the {{season}} auction, {{when}}",
          preheader: "You're in the pool. Watch live and see which team buys you.",
          heading: "Your auction is tomorrow",
          paragraphs: [
            "Hi {{name}},",
            "The {{season}} auction starts {{when}}, and you're in the player pool. Watch it live and see which team buys you — we'll email you the moment it happens.",
          ],
          actions: { open: "Watch it live" },
          footnote: REMINDER_FOOTNOTE.en,
        }),
        organizer: layout({
          subject: "Tomorrow: is the {{season}} auction ready?",
          preheader: "Auction night is {{when}}. Here's where the room stands.",
          heading: "Auction night is tomorrow",
          paragraphs: [
            "Hi {{name}},",
            "The {{season}} auction starts {{when}}. Here's where the room stands:",
          ],
          after: ["{{gapLine}}"],
          actions: { open: "Open the auction" },
          footnote: "You received this because you run {{season}} on DesiAuction.",
        }),
      },
    },
    hi: {
      variants: {
        owner: layout({
          subject: "कल: {{season}} की नीलामी, {{when}}",
          preheader: "आप {{teamName}} के लिए बोली लगा रहे हैं। अपना ओनर रूम कुछ मिनट पहले खोल लें।",
          heading: "आपकी नीलामी कल है",
          paragraphs: [
            "नमस्ते {{name}},",
            "{{season}} की नीलामी {{when}} शुरू होगी। आप {{teamName}} के लिए बोली लगा रहे हैं — अपना ओनर रूम कुछ मिनट पहले खोल लें, ताकि पहले खिलाड़ी के आते ही आपका पैडल तैयार हो।",
          ],
          after: ["फ़ोन या लैपटॉप, दोनों पर चलता है। हो सके तो फ़ोन चार्ज रखें और Wi-Fi पर रहें।"],
          actions: { open: "अपना ओनर रूम खोलें" },
          footnote: REMINDER_FOOTNOTE.hi,
        }),
        player: layout({
          subject: "कल: {{season}} की नीलामी, {{when}}",
          preheader: "आप खिलाड़ियों की सूची में हैं। लाइव देखें कि कौन-सी टीम आपको ख़रीदती है।",
          heading: "आपकी नीलामी कल है",
          paragraphs: [
            "नमस्ते {{name}},",
            "{{season}} की नीलामी {{when}} शुरू होगी, और आप खिलाड़ियों की सूची में हैं। लाइव देखें कि कौन-सी टीम आपको ख़रीदती है — ऐसा होते ही हम आपको ईमेल करेंगे।",
          ],
          actions: { open: "लाइव देखें" },
          footnote: REMINDER_FOOTNOTE.hi,
        }),
        organizer: layout({
          subject: "कल: क्या {{season}} की नीलामी तैयार है?",
          preheader: "नीलामी की रात {{when}} है। रूम की स्थिति नीचे है।",
          heading: "नीलामी की रात कल है",
          paragraphs: [
            "नमस्ते {{name}},",
            "{{season}} की नीलामी {{when}} शुरू होगी। रूम की स्थिति:",
          ],
          after: ["{{gapLine}}"],
          actions: { open: "नीलामी खोलें" },
          footnote: "आपको यह इसलिए मिला क्योंकि आप DesiAuction पर {{season}} चलाते हैं।",
        }),
      },
    },
  },
};

// --- The organizer's results pack (email programme PR9) --------------------------

const AUCTION_RESULTS: EmailTemplateSpec = {
  kind: "auction.results",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [{ id: "results", description: "The season's auction page, with every lot and team." }],
  variables: [
    NAME,
    SEASON,
    text("soldCount", "Players sold.", "38", "38", { computed: true, required: true }),
    text("poolCount", "Players who went under the hammer.", "43", "43", { computed: true }),
    text("spent", "What every team spent together.", "₹12,40,000", "₹12,40,000", {
      computed: true,
    }),
    {
      name: "topBuys",
      description: "The night's top buys, one line each — a paragraph on its own.",
      type: "list",
      computed: true,
      sample: {
        en: ["Arjun Sharma — Cup Kings, ₹75,000", "Rohit Nair — Tigers, ₹60,000"],
        hi: ["अर्जुन शर्मा — कप किंग्स, ₹75,000", "रोहित नायर — टाइगर्स, ₹60,000"],
      },
    },
  ],
  locked: [],
  defaults: {
    en: one(
      layout({
        subject: "{{season}} auction: {{soldCount}} players sold, {{spent}} spent",
        preheader: "Every team, what it spent, and the night's top buys.",
        heading: "The auction is done",
        paragraphs: [
          "Hi {{name}},",
          "{{soldCount}} of {{poolCount}} players were sold in the {{season}} auction, for {{spent}} in all. The night's top buys:",
          "{{topBuys}}",
          "Here's what each team spent:",
        ],
        after: [
          "Every player has been told by email where they went, and every owner has their squad. Next: fixtures.",
        ],
        actions: { results: "See the full results" },
        footnote: "You received this because you run {{season}} on DesiAuction.",
      }),
    ),
    hi: one(
      layout({
        subject: "{{season}} की नीलामी: {{soldCount}} खिलाड़ी बिके, {{spent}} ख़र्च",
        preheader: "हर टीम, उसका ख़र्च, और रात की सबसे बड़ी ख़रीदें।",
        heading: "नीलामी पूरी हो गई",
        paragraphs: [
          "नमस्ते {{name}},",
          "{{season}} की नीलामी में {{poolCount}} में से {{soldCount}} खिलाड़ी बिके, कुल {{spent}} में। रात की सबसे बड़ी ख़रीदें:",
          "{{topBuys}}",
          "हर टीम ने कितना ख़र्च किया:",
        ],
        after: [
          "हर खिलाड़ी को ईमेल से बता दिया गया है कि वे किस टीम में गए, और हर मालिक को उसकी टीम मिल गई है। आगे: मैच।",
        ],
        actions: { results: "पूरे रिज़ल्ट देखें" },
        footnote: "आपको यह इसलिए मिला क्योंकि आप DesiAuction पर {{season}} चलाते हैं।",
      }),
    ),
  },
};

const SOLD: EmailTemplateSpec = {
  kind: "auction.sold",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [
    {
      id: "card",
      description:
        "Their public player card, with its share sheet — shown when the season is public and they are an adult.",
    },
    SEASON_ACTION,
  ],
  variables: [
    NAME,
    SEASON,
    ORG,
    TEAM,
    text("price", "What the team paid (₹75,000).", "₹75,000", "₹75,000", { required: true }),
    text("basePrice", "The player's base price.", "₹25,000", "₹25,000"),
    text(
      "multipleNote",
      "“— three times your base”, when the price was at least 1.5× the base; otherwise nothing.",
      " — 3 times your base",
      " — आपके बेस प्राइस का 3 गुना",
      { computed: true, whenEmpty: "blank" },
    ),
    text(
      "bidStory",
      "Who bid and how many times, as one sentence.",
      "Cup Kings, Tigers and Falcons all bid for you — 7 bids in all, from ₹25,000 to ₹75,000. Cup Kings won.",
      "कप किंग्स, टाइगर्स और फ़ॉल्कन्स — सबने आप पर बोली लगाई। कुल 7 बोलियाँ लगीं, ₹25,000 से ₹75,000 तक। कप किंग्स जीती।",
      { computed: true },
    ),
    text(
      "highlight",
      "A line worth telling (“You were the most expensive buy of the night”), when there is one. Its paragraph is left out otherwise.",
      "You were the most expensive buy of the night",
      "रात की सबसे महंगी ख़रीद आप ही रहे",
      { computed: true, whenEmpty: "drop" },
    ),
    text(
      "shareLine",
      "The nudge to share the player card, when the card is public (a public season, an adult). Its paragraph is left out otherwise.",
      "Your player card is ready. Share it with your groups or post it to your Status — the button below does both.",
      "आपका प्लेयर कार्ड तैयार है। इसे अपने ग्रुप्स में भेजें या अपने स्टेटस पर लगाएँ — नीचे का बटन दोनों करता है।",
      { computed: true, whenEmpty: "drop" },
    ),
  ],
  locked: [],
  note: "The squad table under the paragraphs is written by the code, in the reader's language.",
  defaults: {
    en: one(
      layout({
        subject: "Congratulations — {{teamName}} bought you for {{price}}",
        preheader: "{{teamName}} bought you in the {{season}} auction.",
        heading: "Congratulations, {{name}}",
        paragraphs: [
          "You're a {{teamName}} player. {{bidStory}}",
          "{{highlight}}.",
          "{{shareLine}}",
        ],
        after: [
          "Above is the {{teamName}} squad so far. Your organizer, {{orgName}}, will share fixtures next.",
        ],
        actions: { card: "Share your player card", season: SEE_SEASON.en },
        footnote: `You received this because you were in the {{season}} player pool.`,
      }),
    ),
    hi: one(
      layout({
        subject: "बधाई हो — {{teamName}} ने आपको {{price}} में ख़रीदा",
        preheader: "{{season}} की नीलामी में {{teamName}} ने आपको ख़रीदा।",
        heading: "बधाई हो, {{name}}",
        paragraphs: [
          "अब आप {{teamName}} के खिलाड़ी हैं। {{bidStory}}",
          "{{highlight}}।",
          "{{shareLine}}",
        ],
        after: [
          "ऊपर {{teamName}} की अब तक की टीम है। आपके आयोजक, {{orgName}}, आगे मैचों की जानकारी देंगे।",
        ],
        actions: { card: "अपना प्लेयर कार्ड शेयर करें", season: SEE_SEASON.hi },
        footnote: `आपको यह इसलिए मिला क्योंकि आप {{season}} की नीलामी में थे।`,
      }),
    ),
  },
};

const UNSOLD: EmailTemplateSpec = {
  kind: "auction.unsold",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [SEASON_ACTION],
  variables: [NAME, SEASON, ORG],
  locked: [],
  note: "Said plainly and kindly, and never by text — a message that just says “unsold” lands too hard.",
  defaults: {
    en: one(
      layout({
        subject: "Your {{season}} auction",
        preheader: "You weren't picked this time — you're still registered.",
        heading: "Not this time",
        paragraphs: [
          "Hi {{name}},",
          "The {{season}} auction has finished, and you weren't picked this time. That happens to good players on every auction night — squads fill up fast and teams plan around a few names.",
          "You're still registered with {{orgName}}, and organizers often bring players in as replacements during the season.",
        ],
        actions: { season: SEE_SEASON.en },
        footnote: `You received this because you registered for {{season}}.`,
      }),
    ),
    hi: one(
      layout({
        subject: "आपकी {{season}} नीलामी",
        preheader: "इस बार आपका चयन नहीं हुआ — आपका रजिस्ट्रेशन अभी भी बना हुआ है।",
        heading: "इस बार नहीं",
        paragraphs: [
          "नमस्ते {{name}},",
          "{{season}} की नीलामी पूरी हो गई है, और इस बार आपका चयन नहीं हुआ। हर नीलामी में अच्छे खिलाड़ियों के साथ ऐसा होता है — टीमें जल्दी भर जाती हैं और कुछ गिने-चुने नामों के हिसाब से प्लान बनाती हैं।",
          "आप अभी भी {{orgName}} के साथ रजिस्टर्ड हैं, और सीज़न के दौरान आयोजक अक्सर खिलाड़ियों को रिप्लेसमेंट के तौर पर बुलाते हैं।",
        ],
        actions: { season: SEE_SEASON.hi },
        footnote: `आपको यह इसलिए मिला क्योंकि आपने {{season}} के लिए रजिस्टर किया था।`,
      }),
    ),
  },
};

const OWNER_SUMMARY: EmailTemplateSpec = {
  kind: "auction.owner_summary",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [
    {
      id: "share",
      description:
        "The team's public squad page, with its share sheet — used when the season is public.",
    },
    { id: "team", description: "The season's teams page — used when the season is private." },
  ],
  variables: [
    NAME,
    SEASON,
    TEAM,
    text("squadSize", "How many players the owner bought.", "14", "14"),
    text("spent", "What the owner spent in all.", "₹4,50,000", "₹4,50,000"),
    text("purseLeft", "What is left in the purse.", "₹50,000", "₹50,000"),
    text("squadMin", "The season's minimum squad size.", "15", "15"),
    text(
      "shortBy",
      "How many players short of the minimum. Its paragraph is left out when the squad is full enough.",
      "1",
      "1",
      { whenEmpty: "drop" },
    ),
    text(
      "shareLine",
      "The nudge to share the squad card, when the season is public. Its paragraph is left out otherwise.",
      "Your squad card is ready. Send it to your team group or post it to your Status.",
      "आपकी टीम का कार्ड तैयार है। इसे टीम ग्रुप में भेजें या अपने स्टेटस पर लगाएँ।",
      { computed: true, whenEmpty: "drop" },
    ),
  ],
  locked: [],
  note: "The squad, spend and purse table is written by the code, in the reader's language.",
  defaults: {
    en: one(
      layout({
        subject: "{{teamName}}: your squad from the {{season}} auction",
        preheader: "{{squadSize}} players · {{spent}} spent · {{purseLeft}} left.",
        heading: "Your {{teamName}} squad",
        paragraphs: [
          "Hi {{name}},",
          "The {{season}} auction is done. Here is the squad you built, with what you paid for each player.",
          "{{shareLine}}",
        ],
        after: [
          "Your squad is {{shortBy}} short of the minimum of {{squadMin}}. Your organizer will tell you how the gap is filled.",
        ],
        actions: { share: "Share your squad", team: "Open your team" },
        footnote: "You received this because you own {{teamName}} in {{season}}.",
      }),
    ),
    hi: one(
      layout({
        subject: "{{teamName}}: {{season}} की नीलामी से आपकी टीम",
        preheader: "{{squadSize}} खिलाड़ी · {{spent}} ख़र्च · {{purseLeft}} बचे।",
        heading: "आपकी {{teamName}} टीम",
        paragraphs: [
          "नमस्ते {{name}},",
          "{{season}} की नीलामी पूरी हो गई है। यह रही आपकी बनाई टीम, और हर खिलाड़ी के लिए आपने कितना दिया।",
          "{{shareLine}}",
        ],
        after: [
          "आपकी टीम में कम से कम {{squadMin}} खिलाड़ी चाहिए, और अभी {{shortBy}} कम हैं। कमी कैसे पूरी होगी, यह आपके आयोजक बताएँगे।",
        ],
        actions: { share: "अपनी टीम शेयर करें", team: "अपनी टीम खोलें" },
        footnote: "आपको यह इसलिए मिला क्योंकि {{season}} में {{teamName}} आपकी टीम है।",
      }),
    ),
  },
};

const APPOINTED: EmailTemplateSpec = {
  kind: "team.appointed",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [SEASON_ACTION],
  variables: [
    NAME,
    SEASON,
    ORG,
    TEAM,
    text(
      "roleTitle",
      "Every role being announced, in words (“captain and icon player”).",
      "captain and icon player",
      "कप्तान और आइकन खिलाड़ी",
      { computed: true },
    ),
    {
      name: "roleLines",
      description: "One sentence per role, about what it means. A paragraph on its own.",
      type: "list",
      computed: true,
      sample: {
        en: [
          "You'll lead the side — setting the tone, rallying the team, and making the calls that win close games.",
          "Icon players are the marquee names a team is built around.",
        ],
        hi: [
          "आप टीम की अगुवाई करेंगे — माहौल बनाएँगे, टीम का हौसला बढ़ाएँगे, और करीबी मुकाबलों में जीत दिलाने वाले फ़ैसले लेंगे।",
          "आइकन खिलाड़ी वे बड़े नाम होते हैं जिनके इर्द-गिर्द टीम बनाई जाती है।",
        ],
      },
    },
    flag(
      "ifSignedDirect",
      "Shows its paragraph only for a player who joins the team without the auction (a captain, icon or retained player who was not bought).",
    ),
  ],
  locked: [],
  defaults: {
    en: one(
      layout({
        subject: "You're the {{roleTitle}} of {{teamName}}",
        preheader: "{{orgName}} named you {{roleTitle}} of {{teamName}} for {{season}}.",
        heading: "You're the {{roleTitle}} of {{teamName}}",
        paragraphs: [
          "Congratulations, {{name}}!",
          "{{orgName}} has named you {{roleTitle}} of {{teamName}} for {{season}}.",
          "{{roleLines}}",
          "{{ifSignedDirect}}You join {{teamName}} directly, without going through the auction.",
        ],
        actions: { season: SEE_SEASON.en },
        footnote: `You received this because {{orgName}} named you in {{season}}.`,
      }),
    ),
    hi: one(
      layout({
        subject: "आप {{teamName}} के {{roleTitle}} हैं",
        preheader: "{{orgName}} ने आपको {{season}} के लिए {{teamName}} का {{roleTitle}} बनाया है।",
        heading: "आप {{teamName}} के {{roleTitle}} हैं",
        paragraphs: [
          "बधाई हो, {{name}}!",
          "{{orgName}} ने आपको {{season}} के लिए {{teamName}} का {{roleTitle}} बनाया है।",
          "{{roleLines}}",
          "{{ifSignedDirect}}आप नीलामी में जाए बिना सीधे {{teamName}} में शामिल हो रहे हैं।",
        ],
        actions: { season: SEE_SEASON.hi },
        footnote: `आपको यह इसलिए मिला क्योंकि {{orgName}} ने {{season}} में आपको यह भूमिका दी।`,
      }),
    ),
  },
};

const SQUAD_SHEET: EmailTemplateSpec = {
  kind: "team.squad_sheet",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [SEASON_ACTION],
  variables: [
    NAME,
    SEASON,
    ORG,
    TEAM,
    text("playerCount", "How many players are in the squad.", "15", "15"),
    text(
      "coachClause",
      "“, coached by Ravi”, when the team has a coach; otherwise nothing.",
      ", coached by Ravi Shastri",
      ", कोच रवि शास्त्री",
      { computed: true, whenEmpty: "blank" },
    ),
    text(
      "firstMatch",
      "The first match (“vs Tigers · Sun, 4 Oct 2026, 7:30 am · Malad Ground”). Its paragraph is left out when none is scheduled.",
      "vs Tigers · Sun, 4 Oct 2026, 7:30 am · Malad Ground",
      "vs Tigers · Sun, 4 Oct 2026, 7:30 am · Malad Ground",
      { whenEmpty: "drop" },
    ),
    flag("ifNoFirstMatch", "Shows its paragraph only when no match is scheduled yet.", false),
  ],
  locked: [],
  note: "The squad table, with the coach, is written by the code, in the reader's language.",
  defaults: {
    en: one(
      layout({
        subject: "Meet your {{teamName}} squad",
        preheader:
          "{{playerCount}} players{{coachClause}} — the {{teamName}} squad for {{season}}.",
        heading: "Meet your {{teamName}} squad",
        paragraphs: [
          "Hi {{name}},",
          "{{orgName}} has set the {{teamName}} squad for {{season}}. Here is who you'll be playing with.",
        ],
        after: [
          "{{ifNoFirstMatch}}{{orgName}} will share the fixtures soon.",
          "Your first match: {{firstMatch}}.",
        ],
        actions: { season: SEE_SEASON.en },
        footnote: `You received this because you play for {{teamName}} in {{season}}.`,
      }),
    ),
    hi: one(
      layout({
        subject: "अपनी {{teamName}} टीम से मिलिए",
        preheader:
          "{{playerCount}} खिलाड़ी{{coachClause}} — {{season}} के लिए {{teamName}} की टीम।",
        heading: "अपनी {{teamName}} टीम से मिलिए",
        paragraphs: [
          "नमस्ते {{name}},",
          "{{orgName}} ने {{season}} के लिए {{teamName}} की टीम तय कर दी है। ये रहे आपके साथी खिलाड़ी।",
        ],
        after: [
          "{{ifNoFirstMatch}}{{orgName}} जल्द ही मैचों का शेड्यूल बताएँगे।",
          "आपका पहला मैच: {{firstMatch}}।",
        ],
        actions: { season: SEE_SEASON.hi },
        footnote: `आपको यह इसलिए मिला क्योंकि आप {{season}} में {{teamName}} के लिए खेलते हैं।`,
      }),
    ),
  },
};

const LINEUP: EmailTemplateSpec = {
  kind: "lineup.announced",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [
    {
      id: "season",
      description: "The match — or the player's home, when the season is not public.",
    },
  ],
  variables: [
    NAME,
    SEASON,
    TEAM,
    text("opponent", "The other team.", "Tigers", "टाइगर्स"),
    text(
      "when",
      "The kick-off (“Sun, 4 Oct 2026, 7:30 pm”).",
      "Sun, 4 Oct 2026, 7:30 pm",
      "Sun, 4 Oct 2026, 7:30 pm",
    ),
    text(
      "placeClause",
      "“ at Malad Ground”, when the match has a ground; otherwise nothing.",
      " at Malad Ground",
      ", मलाड ग्राउंड में",
      { computed: true, whenEmpty: "blank" },
    ),
  ],
  locked: [],
  note: "The lineup table is written by the code, in the reader's language.",
  defaults: {
    en: one(
      layout({
        subject: "You're in the {{teamName}} lineup vs {{opponent}}",
        preheader: "{{when}}{{placeClause}} — {{season}}.",
        heading: "You're in the {{teamName}} lineup",
        paragraphs: [
          "Hi {{name}},",
          "You're playing for {{teamName}} against {{opponent}} on {{when}}{{placeClause}}. Here's the lineup.",
        ],
        after: ["Good luck!"],
        actions: { season: "See the match" },
        footnote: `You received this because you play for {{teamName}} in {{season}}.`,
      }),
    ),
    hi: one(
      layout({
        subject: "{{opponent}} के ख़िलाफ़ {{teamName}} की प्लेइंग टीम में आप हैं",
        preheader: "{{when}}{{placeClause}} — {{season}}।",
        heading: "{{teamName}} की प्लेइंग टीम में आप हैं",
        paragraphs: [
          "नमस्ते {{name}},",
          "आप {{when}}{{placeClause}} {{opponent}} के ख़िलाफ़ {{teamName}} के लिए खेल रहे हैं। यह रही टीम।",
        ],
        after: ["शुभकामनाएँ!"],
        actions: { season: "मैच देखें" },
        footnote: `आपको यह इसलिए मिला क्योंकि आप {{season}} में {{teamName}} के लिए खेलते हैं।`,
      }),
    ),
  },
};

// --- The season's matches (email programme PR11) ----------------------------------

const MATCH_TITLE = text(
  "matchTitle",
  "The match, as its teams (“Cup Kings vs Tigers”) — or a lobby (“Lobby 3 · 12 teams”).",
  "Cup Kings vs Tigers",
  "कप किंग्स बनाम टाइगर्स",
  { computed: true },
);
const PLAYS_FOR = {
  en: "You received this because you're on {{teamName}} in {{season}}.",
  hi: "आपको यह इसलिए मिला क्योंकि आप {{season}} में {{teamName}} की टीम में हैं।",
};
const IST_NOTE = {
  en: "All times are in IST. If a match moves, we'll email you.",
  hi: "सभी समय IST में हैं। कोई मैच आगे-पीछे हुआ, तो हम आपको ईमेल करेंगे।",
};
const SEE_MATCHES = { en: "See all matches", hi: "सारे मैच देखें" };
const SEE_MATCH = { en: "See the match", hi: "मैच देखें" };

const SCHEDULE_PUBLISHED: EmailTemplateSpec = {
  kind: "schedule.published",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: [
    { id: "first", label: "Schedule out" },
    { id: "updated", label: "More matches published" },
  ],
  actions: [{ id: "matches", description: "The season's Matches screen, filtered to the team." }],
  variables: [
    NAME,
    SEASON,
    ORG,
    TEAM,
    text(
      "matchCount",
      "How many matches the team has to come (“5 matches”).",
      "5 matches",
      "5 मैच",
      {
        computed: true,
      },
    ),
    text(
      "firstMatch",
      "The team's next match, in short (“Sun 4 Oct vs Tigers”).",
      "Sun 4 Oct vs Tigers",
      "रवि 4 अक्टू॰, टाइगर्स से",
      { computed: true },
    ),
    text(
      "moreLine",
      "When the list is long: how many more are on the season page. Empty otherwise.",
      "…and 3 more on the season page.",
      "…और 3 मैच सीज़न पेज पर।",
      { computed: true, whenEmpty: "drop" },
    ),
  ],
  locked: [],
  note: "The list of matches is written by the code. Held ten minutes and rebuilt on every publish, so a schedule published in three sittings is one mail.",
  defaults: {
    en: {
      variants: {
        first: layout({
          subject: "Your {{teamName}} schedule: {{matchCount}}",
          preheader: "First up: {{firstMatch}}.",
          heading: "Your {{teamName}} schedule is out",
          paragraphs: [
            "Hi {{name}},",
            "{{orgName}} has published the {{season}} schedule. {{teamName}} have {{matchCount}} to play — here they are.",
          ],
          after: ["{{moreLine}}", IST_NOTE.en],
          actions: { matches: SEE_MATCHES.en },
          footnote: PLAYS_FOR.en,
        }),
        updated: layout({
          subject: "More {{teamName}} matches published",
          preheader: "Next up: {{firstMatch}}.",
          heading: "More matches for {{teamName}}",
          paragraphs: [
            "Hi {{name}},",
            "{{orgName}} has published more of the {{season}} schedule. Here are all {{matchCount}} {{teamName}} still have to play.",
          ],
          after: ["{{moreLine}}", IST_NOTE.en],
          actions: { matches: SEE_MATCHES.en },
          footnote: PLAYS_FOR.en,
        }),
      },
    },
    hi: {
      variants: {
        first: layout({
          subject: "{{teamName}} का शेड्यूल: {{matchCount}}",
          preheader: "पहला मैच: {{firstMatch}}।",
          heading: "{{teamName}} का शेड्यूल आ गया",
          paragraphs: [
            "नमस्ते {{name}},",
            "{{orgName}} ने {{season}} का शेड्यूल जारी कर दिया है। {{teamName}} को {{matchCount}} खेलने हैं — ये रहे।",
          ],
          after: ["{{moreLine}}", IST_NOTE.hi],
          actions: { matches: SEE_MATCHES.hi },
          footnote: PLAYS_FOR.hi,
        }),
        updated: layout({
          subject: "{{teamName}} के और मैच जारी हुए",
          preheader: "अगला मैच: {{firstMatch}}।",
          heading: "{{teamName}} के लिए और मैच",
          paragraphs: [
            "नमस्ते {{name}},",
            "{{orgName}} ने {{season}} के और मैच जारी किए हैं। ये रहे {{teamName}} के बाक़ी सभी {{matchCount}}।",
          ],
          after: ["{{moreLine}}", IST_NOTE.hi],
          actions: { matches: SEE_MATCHES.hi },
          footnote: PLAYS_FOR.hi,
        }),
      },
    },
  },
};

const FIXTURE_CHANGED: EmailTemplateSpec = {
  kind: "fixture.changed",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: [
    { id: "moved", label: "Match moved" },
    { id: "cancelled", label: "Match called off" },
  ],
  actions: [{ id: "match", description: "The match on the season's Matches screen." }],
  variables: [
    NAME,
    SEASON,
    ORG,
    TEAM,
    MATCH_TITLE,
    text(
      "when",
      "The new time (“Sun 4 Oct, 7:30 pm”).",
      "Sun 4 Oct, 7:30 pm",
      "रवि 4 अक्टू॰, 7:30 pm",
      {
        computed: true,
        whenEmpty: "blank",
      },
    ),
    text(
      "previous",
      "The time it had (“Sat 3 Oct, 4:00 pm”).",
      "Sat 3 Oct, 4:00 pm",
      "शनि 3 अक्टू॰, 4:00 pm",
      { computed: true },
    ),
    text(
      "reasonLine",
      "The organizer's reason, when they gave one. Empty otherwise.",
      "The organizer's note: “Rain forecast for Saturday.”",
      "आयोजक का नोट: “Rain forecast for Saturday.”",
      { computed: true, whenEmpty: "drop" },
    ),
  ],
  locked: [],
  note: "Held ten minutes; a newer change to the same match replaces a notice still waiting. The date tile and the old time are written by the code.",
  defaults: {
    en: {
      variants: {
        moved: layout({
          subject: "Match moved: {{matchTitle}} is now {{when}}",
          preheader: "It was {{previous}}. Please update your calendar.",
          heading: "Your match has moved",
          paragraphs: [
            "Hi {{name}},",
            "{{orgName}} has moved {{matchTitle}}. It was {{previous}} — here's the new time.",
          ],
          after: [IST_NOTE.en],
          actions: { match: SEE_MATCH.en },
          footnote: PLAYS_FOR.en,
        }),
        cancelled: layout({
          subject: "Called off: {{matchTitle}}, {{previous}}",
          preheader: "{{orgName}} has called this match off.",
          heading: "A match has been called off",
          paragraphs: [
            "Hi {{name}},",
            "{{orgName}} has called off {{matchTitle}}, which was set for {{previous}}.",
          ],
          after: ["{{reasonLine}}", "If it's rearranged, we'll email you the new date."],
          actions: { match: SEE_MATCHES.en },
          footnote: PLAYS_FOR.en,
        }),
      },
    },
    hi: {
      variants: {
        moved: layout({
          subject: "मैच का समय बदला: {{matchTitle}} अब {{when}}",
          preheader: "पहले यह {{previous}} था। कृपया अपना कैलेंडर बदल लें।",
          heading: "आपके मैच का समय बदल गया",
          paragraphs: [
            "नमस्ते {{name}},",
            "{{orgName}} ने {{matchTitle}} का समय बदल दिया है। पहले यह {{previous}} था — नया समय यह है।",
          ],
          after: [IST_NOTE.hi],
          actions: { match: SEE_MATCH.hi },
          footnote: PLAYS_FOR.hi,
        }),
        cancelled: layout({
          subject: "मैच रद्द: {{matchTitle}}, {{previous}}",
          preheader: "{{orgName}} ने यह मैच रद्द कर दिया है।",
          heading: "एक मैच रद्द हो गया",
          paragraphs: [
            "नमस्ते {{name}},",
            "{{orgName}} ने {{matchTitle}} रद्द कर दिया है, जो {{previous}} को होना था।",
          ],
          after: ["{{reasonLine}}", "अगर यह दोबारा तय हुआ, तो हम आपको नई तारीख़ ईमेल करेंगे।"],
          actions: { match: SEE_MATCHES.hi },
          footnote: PLAYS_FOR.hi,
        }),
      },
    },
  },
};

function matchNoticeTemplate(
  kind: "match.result" | "match.award" | "match.confirm_request",
): EmailTemplateSpec {
  const award = kind === "match.award";
  const confirm = kind === "match.confirm_request";
  return {
    locked: [],
    kind,
    format: "layout",
    editable: true,
    editableFields: LAYOUT_FIELDS,
    languages: ["en", "hi"],
    variants: DEFAULT_VARIANT,
    variables: [],
    actions: [{ id: "match", description: "The authenticated recipient's match resolver." }],
    defaults: {
      en: one(
        layout({
          subject: confirm
            ? "Please confirm the match result"
            : award
              ? "You received a match award"
              : "Your match result is ready",
          preheader: "Open your match to see the result and awards.",
          heading: confirm
            ? "Please confirm the match result"
            : award
              ? "You received a match award"
              : "Your match result is ready",
          paragraphs: [
            confirm
              ? "The opposing team recorded this match. Sign in to check the result and confirm it or report a discrepancy."
              : award
                ? "You were selected for a match award. Open the match to see your award and points."
                : "The result of your match has been published. Open the match to see the scorecard and awards.",
          ],
          actions: { match: "See the match" },
          footnote: confirm
            ? "You received this because you manage the opposing team. The confirmation link expires after seven days."
            : "You received this because you played in this match.",
        }),
      ),
      hi: one(
        layout({
          subject: confirm
            ? "मैच का रिज़ल्ट कन्फ़र्म करें"
            : award
              ? "आपको मैच अवॉर्ड मिला है"
              : "आपके मैच का रिज़ल्ट आ गया है",
          preheader: "रिज़ल्ट और अवॉर्ड देखने के लिए अपना मैच खोलें।",
          heading: confirm
            ? "मैच का रिज़ल्ट कन्फ़र्म करें"
            : award
              ? "आपको मैच अवॉर्ड मिला है"
              : "आपके मैच का रिज़ल्ट आ गया है",
          paragraphs: [
            confirm
              ? "विरोधी टीम ने मैच का रिज़ल्ट डाला है। साइन इन करके रिज़ल्ट देखें और कन्फ़र्म करें, या बताएँ क्या ग़लत है।"
              : award
                ? "आपको मैच अवॉर्ड के लिए चुना गया है। अपना अवॉर्ड और पॉइंट्स देखने के लिए मैच खोलें।"
                : "आपके मैच का रिज़ल्ट आ गया है। स्कोरकार्ड और अवॉर्ड देखने के लिए मैच खोलें।",
          ],
          actions: { match: "मैच देखें" },
          footnote: confirm
            ? "आपको यह मेल इसलिए मिला क्योंकि आप विरोधी टीम के मैनेजर हैं। यह लिंक 7 दिन तक चलेगा।"
            : "आपको यह मेल इसलिए मिला क्योंकि आप इस मैच में खेले थे।",
        }),
      ),
    },
  };
}

const PLAYER_CLAIM_INVITE: EmailTemplateSpec = {
  locked: [],
  kind: "player.claim_invite",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  variables: [],
  actions: [{ id: "career", description: "The recipient’s authenticated career." }],
  defaults: {
    en: one(
      layout({
        subject: "Your match stats are ready",
        preheader: "Sign in with your mobile number to see your match stats.",
        heading: "Keep your match stats",
        paragraphs: [
          "Your club linked the guest registration you played under to your mobile number. Sign in to see your recorded performances. The match records stay unchanged.",
        ],
        actions: { career: "See my stats" },
        footnote:
          "You received this because a scorer or organizer added your real mobile number to a guest registration.",
      }),
    ),
    hi: one(
      layout({
        subject: "आपके मैच के आँकड़े तैयार हैं",
        preheader: "मैच के आँकड़े देखने के लिए अपने मोबाइल नंबर से साइन इन करें।",
        heading: "अपने मैच के आँकड़े देखें",
        paragraphs: [
          "आपके क्लब ने आप जिस गेस्ट नाम से खेले थे, उसे आपके मोबाइल नंबर से जोड़ दिया है। अपने मैच के आँकड़े देखने के लिए साइन इन करें। मैच के रिकॉर्ड नहीं बदलते।",
        ],
        actions: { career: "मेरे आँकड़े देखें" },
        footnote:
          "स्कोरर या आयोजक ने आपके गेस्ट नाम के साथ आपका असली मोबाइल नंबर जोड़ा है, इसलिए आपको यह मेल मिला है।",
      }),
    ),
  },
};

const PLAYER_CLAIM_OFFER: EmailTemplateSpec = {
  locked: [],
  kind: "player.claim_offer",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  variables: [],
  actions: [{ id: "claims", description: "The recipient’s open guest-player offers." }],
  defaults: {
    en: one(
      layout({
        subject: "Did you play this match?",
        preheader: "A scorer says a guest player in their match was you.",
        heading: "Is this you?",
        paragraphs: [
          "A scorer entered your mobile number for a guest player in a match they scored. If it was you, accept and the match stats join your career. If not, say so and nothing changes.",
        ],
        actions: { claims: "Check and decide" },
        footnote:
          "You received this because a scorer entered your mobile number for a guest player.",
      }),
    ),
    hi: one(
      layout({
        subject: "क्या आपने यह मैच खेला था?",
        preheader: "एक स्कोरर के हिसाब से उनके मैच में खेले एक गेस्ट खिलाड़ी आप थे।",
        heading: "क्या यह आप हैं?",
        paragraphs: [
          "एक स्कोरर ने अपने मैच के एक गेस्ट खिलाड़ी के लिए आपका मोबाइल नंबर डाला है। अगर वह आप थे, तो स्वीकार करें और मैच के आँकड़े आपके करियर में जुड़ जाएँगे। अगर नहीं, तो बता दें — कुछ नहीं बदलेगा।",
        ],
        actions: { claims: "देखें और तय करें" },
        footnote:
          "एक स्कोरर ने गेस्ट खिलाड़ी के लिए आपका मोबाइल नंबर डाला है, इसलिए आपको यह मेल मिला है।",
      }),
    ),
  },
};

const TOSS_REMINDER: EmailTemplateSpec = {
  locked: [],
  kind: "match.toss_reminder",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  variables: [],
  actions: [{ id: "match", description: "The gated live match page." }],
  defaults: {
    en: one(
      layout({
        subject: "The toss has happened",
        preheader: "Your requested toss reminder.",
        heading: "The toss has happened",
        paragraphs: [
          "You asked for a reminder when the toss happened. Open the match to follow the updates.",
        ],
        actions: { match: "Open match" },
        footnote: "You requested this one-time toss reminder.",
      }),
    ),
    hi: one(
      layout({
        subject: "टॉस हो गया है",
        preheader: "आपका माँगा हुआ टॉस रिमाइंडर।",
        heading: "टॉस हो गया है",
        paragraphs: ["आपने टॉस होने पर रिमाइंडर माँगा था। अपडेट देखने के लिए मैच खोलें।"],
        actions: { match: "मैच खोलें" },
        footnote: "आपने यह एक बार का टॉस रिमाइंडर माँगा था।",
      }),
    ),
  },
};

const MATCH_DAY: EmailTemplateSpec = {
  kind: "match.day",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: [
    { id: "player", label: "Player or owner" },
    { id: "organizer", label: "Organizer (the day at a glance)" },
  ],
  actions: [
    { id: "open", description: "The match, or the organizer's Matches screen for the day." },
  ],
  variables: [
    NAME,
    SEASON,
    ORG,
    text("teamName", "The reader's team.", "Cup Kings", "कप किंग्स", { whenEmpty: "drop" }),
    text(
      "matchTitle",
      "The match (“Cup Kings vs Tigers”).",
      "Cup Kings vs Tigers",
      "कप किंग्स बनाम टाइगर्स",
      {
        computed: true,
        whenEmpty: "drop",
      },
    ),
    text("dayWord", "“today”, or “tomorrow” for a match before 11 am.", "today", "आज", {
      computed: true,
    }),
    text("time", "The kick-off (“7:30 pm”; in Hindi “शाम 7:30”).", "7:30 pm", "शाम 7:30", {
      computed: true,
      whenEmpty: "drop",
    }),
    text(
      "placeClause",
      "“ at Malad Ground”, when the match has a ground; otherwise nothing.",
      " at Malad Ground",
      ", मलाड ग्राउंड में",
      { computed: true, whenEmpty: "blank" },
    ),
    text("matchCount", "How many matches (“3 matches”).", "3 matches", "3 मैच", { computed: true }),
    text(
      "lineupLine",
      "“You're in the lineup.” — only when the lineup was announced and the reader is in it.",
      "You're in the lineup — good luck!",
      "आप प्लेइंग टीम में हैं — शुभकामनाएँ!",
      { computed: true, whenEmpty: "drop" },
    ),
    text(
      "moreLine",
      "When the reader's team plays more than once that day. Empty otherwise.",
      "Cup Kings play twice — both matches are below.",
      "कप किंग्स के दो मैच हैं — दोनों नीचे हैं।",
      { computed: true, whenEmpty: "drop" },
    ),
    text(
      "gapLine",
      "For organizers: lineups still to announce, written by DesiAuction. Empty when every lineup is in.",
      "2 lineups aren't announced yet — announce them from the Matches screen.",
      "2 प्लेइंग टीमें अभी घोषित नहीं हुईं — मैच पेज से घोषित करें।",
      { computed: true, whenEmpty: "drop" },
    ),
  ],
  locked: [],
  note: "Sent by the scheduled sweep: at 7 am IST on the day, or at 6 pm the evening before a match that starts before 11 am. The matchup, the list and the ground's address are written by the code.",
  defaults: {
    en: {
      variants: {
        player: layout({
          subject: "Match day: {{matchTitle}}, {{time}} {{dayWord}}",
          preheader: "{{teamName}} play {{dayWord}}{{placeClause}}. Get there early to warm up.",
          heading: "Your match is {{dayWord}}",
          paragraphs: [
            "Hi {{name}},",
            "{{teamName}} play {{dayWord}} at {{time}}{{placeClause}}. Get there a little early to warm up.",
          ],
          after: [
            "{{lineupLine}}",
            "{{moreLine}}",
            "Times are in IST. Check the match page for any late change.",
          ],
          actions: { open: SEE_MATCH.en },
          footnote: PLAYS_FOR.en,
        }),
        organizer: layout({
          subject: "Match day: {{matchCount}} {{dayWord}} in {{season}}",
          preheader: "Your day at a glance — grounds, times and lineups.",
          heading: "Your match day at a glance",
          paragraphs: [
            "Hi {{name}},",
            "{{season}} has {{matchCount}} {{dayWord}}. Here's the day:",
          ],
          after: ["{{gapLine}}"],
          actions: { open: "Open the matches" },
          footnote: "You received this because you run {{season}} on DesiAuction.",
        }),
      },
    },
    hi: {
      variants: {
        player: layout({
          subject: "मैच डे: {{matchTitle}}, {{dayWord}} {{time}}",
          preheader:
            "{{teamName}} का मैच {{dayWord}}{{placeClause}}। वॉर्म-अप के लिए जल्दी पहुँचें।",
          heading: "आपका मैच {{dayWord}} है",
          paragraphs: [
            "नमस्ते {{name}},",
            "{{teamName}} का मैच {{dayWord}} {{time}} बजे{{placeClause}} है। वॉर्म-अप के लिए थोड़ा पहले पहुँचें।",
          ],
          after: [
            "{{lineupLine}}",
            "{{moreLine}}",
            "समय IST में है। आख़िरी समय के किसी बदलाव के लिए मैच पेज देखें।",
          ],
          actions: { open: SEE_MATCH.hi },
          footnote: PLAYS_FOR.hi,
        }),
        organizer: layout({
          subject: "मैच डे: {{season}} में {{dayWord}} {{matchCount}}",
          preheader: "आपका दिन एक नज़र में — मैदान, समय और प्लेइंग टीमें।",
          heading: "आपका मैच डे, एक नज़र में",
          paragraphs: [
            "नमस्ते {{name}},",
            "{{season}} में {{dayWord}} {{matchCount}} हैं। पूरा दिन यह रहा:",
          ],
          after: ["{{gapLine}}"],
          actions: { open: "मैच खोलें" },
          footnote: "आपको यह इसलिए मिला क्योंकि आप DesiAuction पर {{season}} चलाते हैं।",
        }),
      },
    },
  },
};

// --- The season's end (email programme PR12) ------------------------------------

const CHAMPION = text("champion", "The champion team.", "Cup Kings", "कप किंग्स");

const SEASON_CHAMPION: EmailTemplateSpec = {
  kind: "season.champion",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: [
    { id: "champion", label: "The champion team" },
    { id: "team", label: "Every other team" },
    { id: "organizer", label: "Organizer (the final table)" },
  ],
  actions: [
    { id: "season", description: "The season's page, or the organizer's season overview." },
  ],
  variables: [
    NAME,
    SEASON,
    ORG,
    text("teamName", "The reader's team.", "Tigers", "टाइगर्स", { whenEmpty: "drop" }),
    CHAMPION,
    text(
      "recordLine",
      "The champion's season in one line (“7 wins from 8 matches · 14 points”).",
      "7 wins from 8 matches · 14 points",
      "8 मैचों में 7 जीत · 14 अंक",
      { computed: true },
    ),
    text("place", "Where the reader's team finished (“3rd of 8”).", "3rd of 8", "8 में से तीसरे", {
      computed: true,
      whenEmpty: "drop",
    }),
  ],
  locked: [],
  note: "Sent once, when the organizer announces the champion from the season overview. The trophy panel and the final table are written by the code.",
  defaults: {
    en: {
      variants: {
        champion: layout({
          subject: "Champions! {{champion}} win {{season}}",
          preheader: "{{recordLine}}. What a season.",
          heading: "You're the {{season}} champions",
          paragraphs: [
            "Hi {{name}},",
            "{{orgName}} has named {{champion}} the {{season}} champions — {{recordLine}}. Congratulations to you and the whole squad.",
          ],
          after: ["Thank you for playing. We hope to see you next season."],
          actions: { season: "See the final table" },
          footnote: "You received this because you're on {{champion}} in {{season}}.",
        }),
        team: layout({
          subject: "{{season}} is a wrap — {{champion}} are champions",
          preheader: "{{teamName}} finished {{place}}. Here's the final table.",
          heading: "{{season}} is a wrap",
          paragraphs: [
            "Hi {{name}},",
            "{{orgName}} has named {{champion}} the {{season}} champions. {{teamName}} finished {{place}} — here's how the table ended.",
          ],
          after: ["Thank you for playing. We hope to see you next season."],
          actions: { season: "See the final table" },
          footnote: "You received this because you're on {{teamName}} in {{season}}.",
        }),
        organizer: layout({
          subject: "{{champion}} are your {{season}} champions",
          preheader: "Every team has been told. Here's the final table.",
          heading: "{{champion}} are your champions",
          paragraphs: [
            "Hi {{name}},",
            "You've named {{champion}} the {{season}} champions — {{recordLine}}. We've told every player and owner. Here's the final table:",
          ],
          after: [
            "Running it again? Start the next season from this one — your teams, rules and venues come with it.",
          ],
          actions: { season: "Open the season" },
          footnote: "You received this because you run {{season}} on DesiAuction.",
        }),
      },
    },
    hi: {
      variants: {
        champion: layout({
          subject: "चैंपियन! {{champion}} ने {{season}} जीता",
          preheader: "{{recordLine}}। क्या शानदार सीज़न रहा।",
          heading: "आप {{season}} के चैंपियन हैं",
          paragraphs: [
            "नमस्ते {{name}},",
            "{{orgName}} ने {{champion}} को {{season}} का चैंपियन घोषित किया है — {{recordLine}}। आपको और पूरी टीम को बधाई।",
          ],
          after: ["खेलने के लिए धन्यवाद। अगले सीज़न में फिर मिलेंगे।"],
          actions: { season: "फ़ाइनल टेबल देखें" },
          footnote: "आपको यह इसलिए मिला क्योंकि आप {{season}} में {{champion}} की टीम में हैं।",
        }),
        team: layout({
          subject: "{{season}} पूरा हुआ — {{champion}} चैंपियन",
          preheader: "{{teamName}} {{place}} स्थान पर रहे। यह रही फ़ाइनल टेबल।",
          heading: "{{season}} पूरा हुआ",
          paragraphs: [
            "नमस्ते {{name}},",
            "{{orgName}} ने {{champion}} को {{season}} का चैंपियन घोषित किया है। {{teamName}} {{place}} स्थान पर रहे — टेबल ऐसे ख़त्म हुई।",
          ],
          after: ["खेलने के लिए धन्यवाद। अगले सीज़न में फिर मिलेंगे।"],
          actions: { season: "फ़ाइनल टेबल देखें" },
          footnote: "आपको यह इसलिए मिला क्योंकि आप {{season}} में {{teamName}} की टीम में हैं।",
        }),
        organizer: layout({
          subject: "{{champion}} आपके {{season}} चैंपियन हैं",
          preheader: "हर टीम को बता दिया गया है। यह रही फ़ाइनल टेबल।",
          heading: "{{champion}} आपके चैंपियन हैं",
          paragraphs: [
            "नमस्ते {{name}},",
            "आपने {{champion}} को {{season}} का चैंपियन घोषित किया है — {{recordLine}}। हमने हर खिलाड़ी और मालिक को बता दिया है। यह रही फ़ाइनल टेबल:",
          ],
          after: [
            "फिर से चलाना है? अगला सीज़न इसी से शुरू करें — आपकी टीमें, नियम और मैदान साथ आ जाएँगे।",
          ],
          actions: { season: "सीज़न खोलें" },
          footnote: "आपको यह इसलिए मिला क्योंकि आप DesiAuction पर {{season}} चलाते हैं।",
        }),
      },
    },
  },
};

// --- Passkeys and account deletion (email programme PR14) -----------------------

const SECURITY_PAGE = [
  { id: "security", description: "The account's sign-in devices and passkeys." },
] as const;

const PASSKEY_CHANGED: EmailTemplateSpec = {
  kind: "security.passkey_changed",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: [
    { id: "added", label: "Passkey added" },
    { id: "removed", label: "Passkey removed" },
  ],
  actions: SECURITY_PAGE,
  variables: [
    text("passkeyName", "The passkey's name (“iPhone 15”).", "iPhone 15", "iPhone 15", {
      whenEmpty: "blank",
    }),
  ],
  locked: [IF_NOT_YOU],
  note: "The device and time rows are written by the code, from the request that made the change.",
  defaults: {
    en: {
      variants: {
        added: layout({
          subject: "A passkey was added to your DesiAuction account",
          preheader:
            "“{{passkeyName}}” can now sign in without a code. If this wasn't you, act now.",
          heading: "A passkey was added",
          paragraphs: [
            "A new passkey, “{{passkeyName}}”, was added to your DesiAuction account. It signs in with a fingerprint, face or screen lock — no code needed.",
            "If that was you, there's nothing to do.",
          ],
          after: [IF_NOT_YOU.text.en],
          actions: { security: "Review your passkeys" },
          footnote: "You received this because this is the email on your DesiAuction account.",
        }),
        removed: layout({
          subject: "A passkey was removed from your DesiAuction account",
          preheader: "“{{passkeyName}}” can no longer sign in. If this wasn't you, act now.",
          heading: "A passkey was removed",
          paragraphs: [
            "The passkey “{{passkeyName}}” was removed from your DesiAuction account and can no longer sign in.",
            "If that was you, there's nothing to do.",
          ],
          after: [IF_NOT_YOU.text.en],
          actions: { security: "Review your passkeys" },
          footnote: "You received this because this is the email on your DesiAuction account.",
        }),
      },
    },
    hi: {
      variants: {
        added: layout({
          subject: "आपके DesiAuction अकाउंट में एक पासकी जोड़ी गई",
          preheader:
            "“{{passkeyName}}” अब बिना कोड के साइन इन कर सकती है। अगर यह आपने नहीं किया, तो तुरंत कदम उठाएँ।",
          heading: "एक पासकी जोड़ी गई",
          paragraphs: [
            "आपके DesiAuction अकाउंट में एक नई पासकी, “{{passkeyName}}”, जोड़ी गई है। यह फ़िंगरप्रिंट, चेहरे या स्क्रीन लॉक से साइन इन करती है — कोड की ज़रूरत नहीं।",
            "अगर यह आपने किया है, तो कुछ करने की ज़रूरत नहीं है।",
          ],
          after: [IF_NOT_YOU.text.hi],
          actions: { security: "अपनी पासकी देखें" },
          footnote: "आपको यह इसलिए मिला क्योंकि यह आपके DesiAuction अकाउंट का ईमेल है।",
        }),
        removed: layout({
          subject: "आपके DesiAuction अकाउंट से एक पासकी हटाई गई",
          preheader:
            "“{{passkeyName}}” अब साइन इन नहीं कर सकती। अगर यह आपने नहीं किया, तो तुरंत कदम उठाएँ।",
          heading: "एक पासकी हटाई गई",
          paragraphs: [
            "पासकी “{{passkeyName}}” आपके DesiAuction अकाउंट से हटा दी गई है और अब साइन इन नहीं कर सकती।",
            "अगर यह आपने किया है, तो कुछ करने की ज़रूरत नहीं है।",
          ],
          after: [IF_NOT_YOU.text.hi],
          actions: { security: "अपनी पासकी देखें" },
          footnote: "आपको यह इसलिए मिला क्योंकि यह आपके DesiAuction अकाउंट का ईमेल है।",
        }),
      },
    },
  },
};

const NOT_YOUR_REQUEST: LockedBlock = {
  id: "not-your-request",
  field: "after",
  variants: ["requested"],
  text: {
    en: `Didn't ask for this? Withdraw it from your account page and write to ${SUPPORT} straight away — somebody may have reached your account.`,
    hi: `यह आपने नहीं माँगा? अपने अकाउंट पेज से इसे वापस लें और तुरंत ${SUPPORT} पर लिखें — हो सकता है किसी और ने आपके अकाउंट तक पहुँच बना ली हो।`,
  },
  why: "A deletion request filed from a stolen session must be stoppable by the owner.",
};

const ERASURE_FOOTNOTE = {
  en: "You received this because this is the email on your DesiAuction account.",
  hi: "आपको यह इसलिए मिला क्योंकि यह आपके DesiAuction अकाउंट का ईमेल है।",
};

const ERASURE: EmailTemplateSpec = {
  kind: "security.account_deletion",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: [
    { id: "requested", label: "Request received" },
    { id: "withdrawn", label: "Request withdrawn" },
    { id: "declined", label: "Request declined" },
    { id: "completed", label: "Account deleted" },
  ],
  actions: [
    { id: "account", description: "The account page, where the request can be seen or withdrawn." },
  ],
  variables: [
    NAME,
    text(
      "reasonLine",
      "Why it was declined, in the privacy desk's words. Empty otherwise.",
      "You're the only owner of Malad Cricket Club — appoint another owner first.",
      "You're the only owner of Malad Cricket Club — appoint another owner first.",
      { computed: true, whenEmpty: "drop" },
    ),
  ],
  locked: [NOT_YOUR_REQUEST],
  note: "The last mail, “deleted”, goes to the address the account had, a moment before it is removed.",
  defaults: {
    en: {
      variants: {
        requested: layout({
          subject: "We've received your request to delete your DesiAuction account",
          preheader: "A person reviews every request. We reply within seven days.",
          heading: "Your deletion request is in",
          paragraphs: [
            "Hi {{name}},",
            "We've received your request to delete your DesiAuction account. A person on our team reviews every request, and we reply within seven days.",
            "When it's deleted, your profile, sign-in devices and photo go, and your name, number and email are removed from every club you're in. Your registrations, bids and receipts stay in those clubs' records, without your name.",
          ],
          after: [
            "Changed your mind? Withdraw the request from your account page any time before we act on it.",
            NOT_YOUR_REQUEST.text.en,
          ],
          actions: { account: "See your request" },
          footnote: ERASURE_FOOTNOTE.en,
        }),
        withdrawn: layout({
          subject: "Your DesiAuction account stays — request withdrawn",
          preheader: "Nothing has been deleted.",
          heading: "Your account stays",
          paragraphs: [
            "Hi {{name}},",
            "You withdrew your request to delete your DesiAuction account, so nothing has been deleted. You can ask again any time from your account page.",
          ],
          actions: { account: "Open your account" },
          footnote: ERASURE_FOOTNOTE.en,
        }),
        declined: layout({
          subject: "We couldn't delete your DesiAuction account yet",
          preheader: "Here's why, and what to do next.",
          heading: "We couldn't delete your account yet",
          paragraphs: [
            "Hi {{name}},",
            "We looked at your request to delete your DesiAuction account and couldn't go ahead just now.",
          ],
          after: [
            "{{reasonLine}}",
            `Once that's sorted, you can ask again from your account page. Questions? Write to ${SUPPORT}.`,
          ],
          actions: { account: "Open your account" },
          footnote: ERASURE_FOOTNOTE.en,
        }),
        completed: layout({
          subject: "Your DesiAuction account has been deleted",
          preheader: "As you asked. This is the last email we'll send to this address.",
          heading: "Your account has been deleted",
          paragraphs: [
            "As you asked, we've deleted your DesiAuction account. Your profile, sign-in devices and photo are gone, and your name, number and email have been removed from every club you were in.",
            "Your registrations, bids and receipts stay in those clubs' records, without your name.",
          ],
          after: [
            `This is the last email we'll send to this address. If you ever want to come back, you're welcome to sign up again. Questions? Write to ${SUPPORT}.`,
          ],
          actions: { account: "Get help" },
          footnote:
            "You received this because you asked us to delete the account that used this address.",
        }),
      },
    },
    hi: {
      variants: {
        requested: layout({
          subject: "आपका DesiAuction अकाउंट हटाने का अनुरोध हमें मिल गया है",
          preheader: "हर अनुरोध एक व्यक्ति देखता है। हम सात दिन के अंदर जवाब देंगे।",
          heading: "आपका अनुरोध मिल गया है",
          paragraphs: [
            "नमस्ते {{name}},",
            "आपका DesiAuction अकाउंट हटाने का अनुरोध हमें मिल गया है। हमारी टीम का एक व्यक्ति हर अनुरोध देखता है, और हम सात दिन के अंदर जवाब देंगे।",
            "अकाउंट हटने पर आपकी प्रोफ़ाइल, साइन-इन डिवाइस और फ़ोटो हट जाएँगे, और हर क्लब से आपका नाम, नंबर और ईमेल हटा दिया जाएगा। आपके रजिस्ट्रेशन, बोलियाँ और रसीदें उन क्लबों के रिकॉर्ड में आपके नाम के बिना रहेंगी।",
          ],
          after: [
            "मन बदल गया? हमारे कदम उठाने से पहले कभी भी अपने अकाउंट पेज से अनुरोध वापस लें।",
            NOT_YOUR_REQUEST.text.hi,
          ],
          actions: { account: "अपना अनुरोध देखें" },
          footnote: ERASURE_FOOTNOTE.hi,
        }),
        withdrawn: layout({
          subject: "आपका DesiAuction अकाउंट बना रहेगा — अनुरोध वापस लिया गया",
          preheader: "कुछ भी हटाया नहीं गया है।",
          heading: "आपका अकाउंट बना रहेगा",
          paragraphs: [
            "नमस्ते {{name}},",
            "आपने अपना DesiAuction अकाउंट हटाने का अनुरोध वापस ले लिया है, इसलिए कुछ भी हटाया नहीं गया है। आप अपने अकाउंट पेज से कभी भी फिर से अनुरोध कर सकते हैं।",
          ],
          actions: { account: "अपना अकाउंट खोलें" },
          footnote: ERASURE_FOOTNOTE.hi,
        }),
        declined: layout({
          subject: "हम अभी आपका DesiAuction अकाउंट नहीं हटा सके",
          preheader: "वजह और आगे क्या करें, यहाँ है।",
          heading: "हम अभी आपका अकाउंट नहीं हटा सके",
          paragraphs: [
            "नमस्ते {{name}},",
            "हमने आपका DesiAuction अकाउंट हटाने का अनुरोध देखा, लेकिन अभी आगे नहीं बढ़ सके।",
          ],
          after: [
            "{{reasonLine}}",
            `यह ठीक होने के बाद आप अपने अकाउंट पेज से फिर से अनुरोध कर सकते हैं। कोई सवाल? ${SUPPORT} पर लिखें।`,
          ],
          actions: { account: "अपना अकाउंट खोलें" },
          footnote: ERASURE_FOOTNOTE.hi,
        }),
        completed: layout({
          subject: "आपका DesiAuction अकाउंट हटा दिया गया है",
          preheader: "जैसा आपने कहा था। इस पते पर यह हमारा आख़िरी ईमेल है।",
          heading: "आपका अकाउंट हटा दिया गया है",
          paragraphs: [
            "जैसा आपने कहा था, हमने आपका DesiAuction अकाउंट हटा दिया है। आपकी प्रोफ़ाइल, साइन-इन डिवाइस और फ़ोटो हट गए हैं, और हर क्लब से आपका नाम, नंबर और ईमेल हटा दिया गया है।",
            "आपके रजिस्ट्रेशन, बोलियाँ और रसीदें उन क्लबों के रिकॉर्ड में आपके नाम के बिना रहेंगी।",
          ],
          after: [
            `इस पते पर यह हमारा आख़िरी ईमेल है। कभी लौटना चाहें तो फिर से साइन अप करें, आपका स्वागत है। कोई सवाल? ${SUPPORT} पर लिखें।`,
          ],
          actions: { account: "मदद लें" },
          footnote:
            "आपको यह इसलिए मिला क्योंकि आपने वह अकाउंट हटाने को कहा था जो इस पते से चलता था।",
        }),
      },
    },
  },
};

// --- The season's pass (email programme PR15) -----------------------------------

const PASS_NAME = text(
  "passName",
  "The pass asked for or given (“Pro Pass”).",
  "Pro Pass",
  "Pro Pass",
  {
    computed: true,
  },
);
const CURRENT_PASS = text(
  "currentPass",
  "The pass the season is on now (“Free”).",
  "Free",
  "Free",
  {
    computed: true,
  },
);
const PASS_RUN_FOOTNOTE = {
  en: "You received this because you run {{season}} on DesiAuction.",
  hi: "आपको यह इसलिए मिला क्योंकि आप DesiAuction पर {{season}} चलाते हैं।",
};

const PLAN_REQUESTED: EmailTemplateSpec = {
  kind: "plan.requested",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [{ id: "season", description: "The season's overview, where the pass card is." }],
  variables: [NAME, SEASON, PASS_NAME, CURRENT_PASS],
  locked: [],
  defaults: {
    en: one(
      layout({
        subject: "We've got your {{passName}} request for {{season}}",
        preheader: "A person on our team answers every request. We'll email you the answer.",
        heading: "Your pass request is in",
        paragraphs: [
          "Hi {{name}},",
          "You asked to move {{season}} from {{currentPass}} to {{passName}}. A person on our team answers every request, and we'll email you as soon as it's decided.",
        ],
        after: [
          "Nothing changes until then: the season keeps running on {{currentPass}}, and nothing is charged.",
        ],
        actions: { season: "Open the season" },
        footnote: PASS_RUN_FOOTNOTE.en,
      }),
    ),
    hi: one(
      layout({
        subject: "{{season}} के लिए आपका {{passName}} अनुरोध हमें मिल गया है",
        preheader: "हर अनुरोध हमारी टीम का एक व्यक्ति देखता है। जवाब हम ईमेल करेंगे।",
        heading: "आपका पास अनुरोध मिल गया है",
        paragraphs: [
          "नमस्ते {{name}},",
          "आपने {{season}} को {{currentPass}} से {{passName}} पर ले जाने का अनुरोध किया है। हर अनुरोध हमारी टीम का एक व्यक्ति देखता है, और फ़ैसला होते ही हम आपको ईमेल करेंगे।",
        ],
        after: [
          "तब तक कुछ नहीं बदलेगा: सीज़न {{currentPass}} पर चलता रहेगा, और कोई पैसा नहीं लिया जाएगा।",
        ],
        actions: { season: "सीज़न खोलें" },
        footnote: PASS_RUN_FOOTNOTE.hi,
      }),
    ),
  },
};

const PLAN_ANSWERED: EmailTemplateSpec = {
  kind: "plan.answered",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: [
    { id: "granted", label: "Granted" },
    { id: "declined", label: "Declined" },
  ],
  actions: [{ id: "season", description: "The season's overview, where the pass card is." }],
  variables: [
    NAME,
    SEASON,
    PASS_NAME,
    CURRENT_PASS,
    text(
      "noteLine",
      "The operator's note, when they wrote one. Empty otherwise.",
      "Our note: “Happy to help — tell us if you need more.”",
      "हमारा नोट: “Happy to help — tell us if you need more.”",
      { computed: true, whenEmpty: "drop" },
    ),
  ],
  locked: [],
  note: "The new limits (teams, players) are written by the code from the pass itself.",
  defaults: {
    en: {
      variants: {
        granted: layout({
          subject: "{{season}} is now on {{passName}}",
          preheader: "Your request was granted. Here's what the season can hold now.",
          heading: "{{season}} is on {{passName}}",
          paragraphs: [
            "Hi {{name}},",
            "Your request was granted: {{season}} has moved from {{currentPass}} to {{passName}}, starting now. Here's what it can hold:",
          ],
          after: ["{{noteLine}}"],
          actions: { season: "Open the season" },
          footnote: PASS_RUN_FOOTNOTE.en,
        }),
        declined: layout({
          subject: "Your {{passName}} request for {{season}}",
          preheader: "We couldn't grant it this time. The season stays on {{currentPass}}.",
          heading: "We couldn't grant this request",
          paragraphs: [
            "Hi {{name}},",
            "We couldn't move {{season}} to {{passName}} this time, so it stays on {{currentPass}}. Everything already in the season stays as it is.",
          ],
          after: [
            "{{noteLine}}",
            `Want to talk it through? Reply to ${SUPPORT} and a person will get back to you.`,
          ],
          actions: { season: "Open the season" },
          footnote: PASS_RUN_FOOTNOTE.en,
        }),
      },
    },
    hi: {
      variants: {
        granted: layout({
          subject: "{{season}} अब {{passName}} पर है",
          preheader: "आपका अनुरोध मंज़ूर हो गया। अब सीज़न में इतना आ सकता है।",
          heading: "{{season}} {{passName}} पर है",
          paragraphs: [
            "नमस्ते {{name}},",
            "आपका अनुरोध मंज़ूर हो गया: {{season}} अब {{currentPass}} से {{passName}} पर है, अभी से। अब इसमें इतना आ सकता है:",
          ],
          after: ["{{noteLine}}"],
          actions: { season: "सीज़न खोलें" },
          footnote: PASS_RUN_FOOTNOTE.hi,
        }),
        declined: layout({
          subject: "{{season}} के लिए आपका {{passName}} अनुरोध",
          preheader: "इस बार हम इसे मंज़ूर नहीं कर सके। सीज़न {{currentPass}} पर रहेगा।",
          heading: "हम यह अनुरोध मंज़ूर नहीं कर सके",
          paragraphs: [
            "नमस्ते {{name}},",
            "इस बार हम {{season}} को {{passName}} पर नहीं ले जा सके, इसलिए यह {{currentPass}} पर ही रहेगा। सीज़न में जो कुछ है, वह वैसा ही रहेगा।",
          ],
          after: [
            "{{noteLine}}",
            `इस पर बात करनी है? ${SUPPORT} पर लिखें, हमारी टीम का एक व्यक्ति आपसे संपर्क करेगा।`,
          ],
          actions: { season: "सीज़न खोलें" },
          footnote: PASS_RUN_FOOTNOTE.hi,
        }),
      },
    },
  },
};

// --- Money -----------------------------------------------------------------------

const FINANCE: EmailTemplateSpec = {
  kind: "finance.document.issued",
  format: "plain",
  editable: true,
  editableFields: PLAIN_FIELDS,
  languages: ["en", "hi"],
  variants: [
    { id: "receipt", label: "Receipt" },
    { id: "invoice", label: "Invoice" },
    { id: "correction", label: "Correction" },
    { id: "other", label: "Any other document" },
  ],
  actions: [],
  variables: [],
  locked: [],
  note: "The document itself — the amounts, the lines, the numbers — is the club's certified document text, reproduced exactly, and is never editable here. You can change the subject line and add opening paragraphs above it. The document is always included, after them.",
  defaults: {
    en: {
      variants: {
        receipt: plain("Your receipt from DesiAuction", []),
        invoice: plain("Your invoice from DesiAuction", []),
        correction: plain("A corrected document from DesiAuction", []),
        other: plain("A document from DesiAuction", []),
      },
    },
    hi: {
      variants: {
        receipt: plain("DesiAuction से आपकी रसीद", []),
        invoice: plain("DesiAuction से आपका इनवॉइस", []),
        correction: plain("DesiAuction से एक सुधारा हुआ दस्तावेज़", []),
        other: plain("DesiAuction से एक दस्तावेज़", []),
      },
    },
  },
};

// --- The organizer's club (email programme PR5) ----------------------------------

const RUN_FOOTNOTE = {
  en: "You received this because you run {{season}} on DesiAuction.",
  hi: "आपको यह इसलिए मिला क्योंकि आप DesiAuction पर {{season}} चलाते हैं।",
};
const REVIEW_ACTION = { en: "Review registrations", hi: "रजिस्ट्रेशन देखें" };
const OPEN_SEASON = { en: "Open your season", hi: "अपना सीज़न खोलें" };

/**
 * "YOUR CLUB IS READY" — to the organizer who just created a club. The three
 * steps to auction night are a details table the code writes (they name the
 * product's own screens); the button opens the club.
 */
const CLUB_WELCOME: EmailTemplateSpec = {
  kind: "club.welcome",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [{ id: "club", description: "The club's own page, where setup continues." }],
  variables: [NAME, ORG],
  locked: [],
  defaults: {
    en: one(
      layout({
        subject: "{{orgName}} is ready on DesiAuction",
        preheader: "Three steps take you from here to auction night.",
        heading: "Your club is ready",
        paragraphs: [
          "Hi {{name}},",
          "{{orgName}} is set up on DesiAuction. Three steps take you from here to auction night:",
        ],
        after: [
          `Stuck on anything? Write to ${SUPPORT} and a person will help, or book a 20-minute walkthrough at desiauction.in/schedule-demo.`,
        ],
        actions: { club: "Open your club" },
        footnote: "You received this because you created {{orgName}} on DesiAuction.",
      }),
    ),
    hi: one(
      layout({
        subject: "{{orgName}} DesiAuction पर तैयार है",
        preheader: "यहाँ से नीलामी की रात तक बस तीन कदम।",
        heading: "आपका क्लब तैयार है",
        paragraphs: [
          "नमस्ते {{name}},",
          "{{orgName}} DesiAuction पर सेट हो गया है। यहाँ से नीलामी की रात तक बस तीन कदम:",
        ],
        after: [
          `कहीं अटक गए? ${SUPPORT} पर लिखें, हमारी टीम मदद करेगी — या desiauction.in/schedule-demo पर 20 मिनट का डेमो बुक करें।`,
        ],
        actions: { club: "अपना क्लब खोलें" },
        footnote: "आपको यह इसलिए मिला क्योंकि आपने DesiAuction पर {{orgName}} बनाया।",
      }),
    ),
  },
};

// --- Club invitations (email programme PR13) --------------------------------------

const CLUB_LINK_ONLY_YOURS: LockedBlock = {
  id: "club-link-only-yours",
  field: "after",
  text: {
    en: "This link is yours alone. Whoever opens it joins the club, so please don't forward it. It works once, for 7 days.",
    hi: "यह लिंक सिर्फ़ आपके लिए है। जो भी इसे खोलेगा वह क्लब में जुड़ जाएगा, इसलिए इसे आगे न भेजें। यह एक बार, 7 दिन तक चलेगा।",
  },
  why: "The invitation link IS the access: the reader must be told not to pass it on.",
};
const ROLE_NAME = text(
  "roleName",
  "The access the link gives (“staff”, “a member”).",
  "staff",
  "स्टाफ़",
  {
    computed: true,
  },
);
const ROLE_LINE = text(
  "roleLine",
  "What that access lets them do, written by DesiAuction.",
  "As staff you can run seasons, teams, registrations and matches — not the money or who has access.",
  "स्टाफ़ के तौर पर आप सीज़न, टीमें, रजिस्ट्रेशन और मैच चला सकते हैं — पैसे या एक्सेस नहीं।",
  { computed: true },
);

const CLUB_INVITE: EmailTemplateSpec = {
  kind: "club.invite",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [{ id: "accept", description: "The one-time link that joins the club." }],
  variables: [ORG, INVITER, ROLE_NAME, ROLE_LINE],
  locked: [CLUB_LINK_ONLY_YOURS],
  note: "Sent directly, never queued: the link is the access itself.",
  defaults: {
    en: one(
      layout({
        subject: "{{inviterName}} invited you to join {{orgName}} on DesiAuction",
        preheader: "Join as {{roleName}} — the link works once, for 7 days.",
        heading: "Join {{orgName}}",
        paragraphs: [
          "Hi,",
          "{{inviterName}} has invited you to help run {{orgName}} on DesiAuction, as {{roleName}}.",
          "{{roleLine}}",
        ],
        after: [CLUB_LINK_ONLY_YOURS.text.en],
        actions: { accept: "Join {{orgName}}" },
        footnote: "You received this because {{inviterName}} entered this address to invite you.",
      }),
    ),
    hi: one(
      layout({
        subject: "{{inviterName}} ने आपको DesiAuction पर {{orgName}} से जुड़ने के लिए बुलाया है",
        preheader: "{{roleName}} के रूप में जुड़ें — लिंक एक बार, 7 दिन तक चलेगा।",
        heading: "{{orgName}} से जुड़ें",
        paragraphs: [
          "नमस्ते,",
          "{{inviterName}} ने आपको DesiAuction पर {{orgName}} चलाने में मदद के लिए {{roleName}} के रूप में बुलाया है।",
          "{{roleLine}}",
        ],
        after: [CLUB_LINK_ONLY_YOURS.text.hi],
        actions: { accept: "{{orgName}} से जुड़ें" },
        footnote: "आपको यह इसलिए मिला क्योंकि {{inviterName}} ने आपको बुलाने के लिए यह पता डाला।",
      }),
    ),
  },
};

const CLUB_MEMBER_JOINED: EmailTemplateSpec = {
  kind: "club.member_joined",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [{ id: "members", description: "The club's members, where access can be changed." }],
  variables: [
    NAME,
    ORG,
    text("memberName", "Who joined, as they gave their name.", "Rahul Mehta", "राहुल मेहता"),
    ROLE_NAME,
  ],
  locked: [],
  defaults: {
    en: one(
      layout({
        subject: "{{memberName}} joined {{orgName}} as {{roleName}}",
        preheader: "They used an invite link. You can change their access any time.",
        heading: "{{memberName}} joined {{orgName}}",
        paragraphs: [
          "Hi {{name}},",
          "{{memberName}} used an invite link and joined {{orgName}} as {{roleName}}.",
        ],
        after: [
          "Not someone you expected? Remove them from the members page — their access ends at once.",
        ],
        actions: { members: "See the members" },
        footnote: "You received this because you sent the invite or own {{orgName}}.",
      }),
    ),
    hi: one(
      layout({
        subject: "{{memberName}} {{roleName}} के रूप में {{orgName}} से जुड़े",
        preheader: "उन्होंने इनवाइट लिंक इस्तेमाल किया। आप कभी भी उनका एक्सेस बदल सकते हैं।",
        heading: "{{memberName}} {{orgName}} से जुड़े",
        paragraphs: [
          "नमस्ते {{name}},",
          "{{memberName}} ने इनवाइट लिंक से {{orgName}} जॉइन किया है, {{roleName}} के रूप में।",
        ],
        after: [
          "क्या आप इनकी उम्मीद नहीं कर रहे थे? उन्हें मेंबर्स पेज से हटा दें — उनका एक्सेस तुरंत ख़त्म हो जाएगा।",
        ],
        actions: { members: "मेंबर्स देखें" },
        footnote: "आपको यह इसलिए मिला क्योंकि आपने इनवाइट भेजा या आप {{orgName}} के मालिक हैं।",
      }),
    ),
  },
};

const PLAYER_NAME = text(
  "playerName",
  "The player who registered, as they gave their name.",
  "Rohit Nair",
  "रोहित नायर",
);

/** "YOUR FIRST REGISTRATION IS IN" — once per season, to its organizers. */
const REGISTRATION_FIRST: EmailTemplateSpec = {
  kind: "registration.first",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [{ id: "review", description: "The season's registrations awaiting review." }],
  variables: [NAME, SEASON, PLAYER_NAME],
  locked: [],
  defaults: {
    en: one(
      layout({
        subject: "First player in: {{playerName}} registered for {{season}}",
        preheader:
          "Your season is live. From now on, one summary a morning while registrations wait.",
        heading: "Your first registration is in",
        paragraphs: [
          "Hi {{name}},",
          "{{playerName}} just registered for {{season}} — your first player. Review them now so they know where they stand.",
        ],
        after: [
          "From here on we'll email you one summary at 9 am on days registrations are waiting, instead of a mail for every player.",
        ],
        actions: { review: REVIEW_ACTION.en },
        footnote: RUN_FOOTNOTE.en,
      }),
    ),
    hi: one(
      layout({
        subject: "पहला खिलाड़ी आ गया: {{playerName}} ने {{season}} के लिए रजिस्टर किया",
        preheader:
          "आपका सीज़न शुरू हो गया। अब से, रजिस्ट्रेशन इंतज़ार में हों तो हर सुबह एक सारांश।",
        heading: "आपका पहला रजिस्ट्रेशन आ गया",
        paragraphs: [
          "नमस्ते {{name}},",
          "{{playerName}} ने अभी {{season}} के लिए रजिस्टर किया है — आपका पहला खिलाड़ी। अभी देख लें, ताकि उन्हें पता रहे कि वे कहाँ खड़े हैं।",
        ],
        after: [
          "अब से, जिस दिन रजिस्ट्रेशन इंतज़ार में होंगे, हम हर खिलाड़ी के लिए अलग मेल के बजाय सुबह 9 बजे एक सारांश भेजेंगे।",
        ],
        actions: { review: REVIEW_ACTION.hi },
        footnote: RUN_FOOTNOTE.hi,
      }),
    ),
  },
};

/**
 * THE 9 AM DIGEST — one mail per organizer per day, only on days something
 * is waiting, covering every season they review. Each season and its count is
 * a details table the code writes.
 */
const REGISTRATION_DIGEST: EmailTemplateSpec = {
  kind: "registration.digest",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [{ id: "review", description: "The registrations awaiting review." }],
  variables: [
    NAME,
    text(
      "waiting",
      'How many are waiting, with the noun ("12 registrations", "1 registration").',
      "12 registrations",
      "12 रजिस्ट्रेशन",
      { required: true, computed: true },
    ),
  ],
  locked: [],
  defaults: {
    en: one(
      layout({
        subject: "{{waiting}} waiting for your review",
        preheader:
          "Players are waiting to hear back. Here's where each season stands this morning.",
        heading: "Registrations waiting for you",
        paragraphs: [
          "Hi {{name}},",
          "Players are waiting to hear back. Here's each season this morning, with how long the oldest has waited:",
        ],
        after: ["You get this at 9 am, and only on days something is waiting."],
        actions: { review: REVIEW_ACTION.en },
        footnote: "You received this because you review registrations for a club on DesiAuction.",
      }),
    ),
    hi: one(
      layout({
        subject: "{{waiting}} आपकी समीक्षा के इंतज़ार में",
        preheader: "खिलाड़ी जवाब का इंतज़ार कर रहे हैं। आज सुबह हर सीज़न की स्थिति नीचे है।",
        heading: "आपके इंतज़ार में रजिस्ट्रेशन",
        paragraphs: [
          "नमस्ते {{name}},",
          "खिलाड़ी जवाब का इंतज़ार कर रहे हैं। आज सुबह हर सीज़न की स्थिति, और सबसे पुराना कितने दिन से इंतज़ार में है:",
        ],
        after: ["यह मेल सुबह 9 बजे आता है, और सिर्फ़ उन्हीं दिनों जब कुछ इंतज़ार में हो।"],
        actions: { review: REVIEW_ACTION.hi },
        footnote:
          "आपको यह इसलिए मिला क्योंकि आप DesiAuction पर किसी क्लब के रजिस्ट्रेशन देखते हैं।",
      }),
    ),
  },
};

const CONTEST: LockedBlock = {
  id: "contest",
  field: "after",
  text: {
    en: `Think this is a mistake? Write to ${SUPPORT} and a person will look at it again.`,
    hi: `आपको लगता है यह ग़लती है? ${SUPPORT} पर लिखें, हमारी टीम इसे फिर से देखेगी।`,
  },
  why: "An organizer whose page we took down must always be told how to contest it.",
};

/** DesiAuction took a season's public page down — the organizer hears it from us, with why. */
const SEASON_HELD: EmailTemplateSpec = {
  kind: "season.held",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [{ id: "season", description: "The season's own page." }],
  variables: [
    NAME,
    SEASON,
    text(
      "reason",
      "Why the page was taken down, as our moderator wrote it.",
      "the page used another club's logo",
      "पेज पर किसी और क्लब का लोगो था",
      { required: true, computed: true },
    ),
  ],
  locked: [CONTEST],
  note: "Nobody but a platform admin can stop this mail: an organizer must never learn of a take-down from a blank page.",
  defaults: {
    en: one(
      layout({
        subject: "{{season}} has been taken off public view",
        preheader:
          "Only the public page is hidden. Your season keeps working for you, your players and owners.",
        heading: "We've hidden your season's public page",
        paragraphs: [
          "Hi {{name}},",
          "DesiAuction has made the public page for {{season}} private. Only the public page is hidden — the season keeps working for you, your players and your team owners.",
          "The reason: {{reason}}",
        ],
        after: [CONTEST.text.en],
        actions: { season: OPEN_SEASON.en },
        footnote: RUN_FOOTNOTE.en,
      }),
    ),
    hi: one(
      layout({
        subject: "{{season}} को सार्वजनिक पेज से हटा दिया गया है",
        preheader:
          "सिर्फ़ सार्वजनिक पेज छिपाया गया है। आपका सीज़न आपके, खिलाड़ियों और मालिकों के लिए चलता रहेगा।",
        heading: "हमने आपके सीज़न का सार्वजनिक पेज छिपा दिया है",
        paragraphs: [
          "नमस्ते {{name}},",
          "DesiAuction ने {{season}} का सार्वजनिक पेज प्राइवेट कर दिया है। सिर्फ़ सार्वजनिक पेज छिपाया गया है — सीज़न आपके, आपके खिलाड़ियों और टीम मालिकों के लिए चलता रहेगा।",
          "वजह: {{reason}}",
        ],
        after: [CONTEST.text.hi],
        actions: { season: OPEN_SEASON.hi },
        footnote: RUN_FOOTNOTE.hi,
      }),
    ),
  },
};

const SEASON_RELEASED: EmailTemplateSpec = {
  kind: "season.released",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [{ id: "season", description: "The season's own page, where it is published." }],
  variables: [NAME, SEASON],
  locked: [],
  defaults: {
    en: one(
      layout({
        subject: "{{season}} can go public again",
        preheader: "We've lifted our hold. It stays private until you publish it.",
        heading: "Your season's page is back in your hands",
        paragraphs: [
          "Hi {{name}},",
          "We've lifted the hold on {{season}}. It stays private until you publish it again from the season page.",
        ],
        actions: { season: OPEN_SEASON.en },
        footnote: RUN_FOOTNOTE.en,
      }),
    ),
    hi: one(
      layout({
        subject: "{{season}} फिर से सार्वजनिक हो सकता है",
        preheader: "हमने रोक हटा दी है। जब तक आप इसे पब्लिश नहीं करते, यह प्राइवेट रहेगा।",
        heading: "आपके सीज़न का पेज फिर से आपके हाथ में है",
        paragraphs: [
          "नमस्ते {{name}},",
          "हमने {{season}} से रोक हटा दी है। जब तक आप सीज़न पेज से इसे फिर से पब्लिश नहीं करते, यह प्राइवेट रहेगा।",
        ],
        actions: { season: OPEN_SEASON.hi },
        footnote: RUN_FOOTNOTE.hi,
      }),
    ),
  },
};

// --- Feedback --------------------------------------------------------------------

const ASK_VARIABLES: readonly TemplateVariable[] = [
  text("name", "The person's name. Its paragraph is left out when we have none.", "Rohan", "रोहन", {
    whenEmpty: "drop",
  }),
  flag("ifNoName", "Shows its paragraph only when we have no name for the person.", false),
  text("days", "How many days the review link works.", "30", "30"),
  text(
    "accountUrl",
    "The link to their account settings, where the switch is.",
    "https://desiauction.in/account",
    "https://desiauction.in/account",
  ),
];

const PLATFORM_OPENING = {
  organizer: {
    en: "You've run a tournament on DesiAuction, and we'd like to know how it went — what worked, and what got in your way. It takes two minutes:",
    hi: "आपने DesiAuction पर एक टूर्नामेंट चलाया है, और हम जानना चाहेंगे कि वह कैसा रहा — क्या अच्छा चला, और कहाँ दिक्कत आई। इसमें बस दो मिनट लगेंगे:",
  },
  owner: {
    en: "You bid for a team in an auction on DesiAuction, and we'd like to know how it went from your side of the room — what worked, and what got in your way. Two minutes:",
    hi: "आपने DesiAuction की एक नीलामी में टीम के लिए बोली लगाई, और हम जानना चाहेंगे कि आपकी तरफ़ से वह कैसी रही — क्या अच्छा चला, और कहाँ दिक्कत आई। बस दो मिनट:",
  },
  general: {
    en: "You've used DesiAuction, and we'd like to know how it went — what worked, and what got in your way. It takes two minutes:",
    hi: "आपने DesiAuction इस्तेमाल किया है, और हम जानना चाहेंगे कि वह कैसा रहा — क्या अच्छा चला, और कहाँ दिक्कत आई। इसमें बस दो मिनट लगेंगे:",
  },
} as const;

function platformAsk(language: MessageLanguage, audience: keyof typeof PLATFORM_OPENING) {
  return language === "en"
    ? layout({
        subject: "How has DesiAuction worked for you?",
        preheader: "Two minutes on what worked and what got in your way.",
        heading: "How has DesiAuction worked for you?",
        paragraphs: ["{{ifNoName}}Hi,", "Hi {{name}},", PLATFORM_OPENING[audience].en],
        after: [
          "The link is yours and works for {{days}} days. Nothing you write is shown to anyone unless you tick the box that says we may quote it.",
          'Don\'t want to be asked? Switch off "Feedback requests" in your account settings: {{accountUrl}}',
        ],
        actions: { review: "Write your review" },
        footnote: "You received this because you used DesiAuction recently.",
      })
    : layout({
        subject: "DesiAuction आपके लिए कैसा रहा?",
        preheader: "दो मिनट में बताइए — क्या अच्छा चला और कहाँ दिक्कत आई।",
        heading: "DesiAuction आपके लिए कैसा रहा?",
        paragraphs: ["{{ifNoName}}नमस्ते,", "नमस्ते {{name}},", PLATFORM_OPENING[audience].hi],
        after: [
          "यह लिंक सिर्फ़ आपके लिए है और {{days}} दिन तक चलेगा। आप जो लिखेंगे वह किसी को नहीं दिखाया जाएगा, जब तक आप वह बॉक्स न चुनें जिसमें लिखा है कि हम उसे कोट कर सकते हैं।",
          'नहीं चाहते कि हम पूछें? अपनी अकाउंट सेटिंग में "Feedback requests" बंद करें: {{accountUrl}}',
        ],
        actions: { review: "अपना रिव्यू लिखें" },
        footnote: "आपको यह इसलिए मिला क्योंकि आपने हाल ही में DesiAuction इस्तेमाल किया।",
      });
}

const PLATFORM_ASK: EmailTemplateSpec = {
  kind: "review.platform_ask",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: [
    { id: "organizer", label: "To an organizer" },
    { id: "owner", label: "To a team owner" },
    { id: "general", label: "To anyone else" },
  ],
  actions: [{ id: "review", description: "Their own review link. Shown right after the opening." }],
  variables: ASK_VARIABLES,
  locked: [],
  defaults: {
    en: {
      variants: {
        organizer: platformAsk("en", "organizer"),
        owner: platformAsk("en", "owner"),
        general: platformAsk("en", "general"),
      },
    },
    hi: {
      variants: {
        organizer: platformAsk("hi", "organizer"),
        owner: platformAsk("hi", "owner"),
        general: platformAsk("hi", "general"),
      },
    },
  },
};

function seasonAsk(language: MessageLanguage, role: "player" | "owner") {
  if (language === "en") {
    return layout({
      subject: "How was {{season}}?",
      preheader: "Two minutes on {{season}} — for the players and owners deciding on next season.",
      heading: "How was {{season}}?",
      paragraphs: [
        "{{ifNoName}}Hi,",
        "Hi {{name}},",
        role === "owner"
          ? "You bid for a team in {{season}}, run by {{orgName}}. How did it go? Other players and owners deciding whether to join next time would like to know."
          : "You played in {{season}}, run by {{orgName}}. How did it go? Other players and owners deciding whether to join next time would like to know.",
      ],
      after: [
        `Once our team has read it, your review may appear on the season's public page. It carries your name only if you tick the box that says so; otherwise it says ${role === "owner" ? '"A team owner"' : '"A player"'}.`,
        'The link is yours and works for {{days}} days. Don\'t want to be asked? Switch off "Feedback requests" at {{accountUrl}}',
      ],
      actions: { review: "Review the season" },
      footnote: "You received this because you took part in {{season}} on DesiAuction.",
    });
  }
  return layout({
    subject: "{{season}} कैसा रहा?",
    preheader:
      "{{season}} के बारे में दो मिनट — उन खिलाड़ियों और टीम मालिकों के लिए जो अगले सीज़न का फ़ैसला कर रहे हैं।",
    heading: "{{season}} कैसा रहा?",
    paragraphs: [
      "{{ifNoName}}नमस्ते,",
      "नमस्ते {{name}},",
      role === "owner"
        ? "आपने {{season}} में एक टीम के लिए बोली लगाई, जिसे {{orgName}} चला रहे थे। यह कैसा रहा? अगली बार जुड़ने का फ़ैसला कर रहे दूसरे खिलाड़ी और टीम मालिक यह जानना चाहेंगे।"
        : "आप {{season}} में खेले, जिसे {{orgName}} चला रहे थे। यह कैसा रहा? अगली बार जुड़ने का फ़ैसला कर रहे दूसरे खिलाड़ी और टीम मालिक यह जानना चाहेंगे।",
    ],
    after: [
      `हमारी टीम के पढ़ने के बाद, आपका रिव्यू सीज़न के पब्लिक पेज पर दिख सकता है। उसमें आपका नाम तभी होगा जब आप इसके लिए बॉक्स चुनेंगे; वरना उसमें ${role === "owner" ? '"A team owner"' : '"A player"'} लिखा होगा।`,
      'यह लिंक सिर्फ़ आपके लिए है और {{days}} दिन तक चलेगा। नहीं चाहते कि हम पूछें? {{accountUrl}} पर "Feedback requests" बंद करें',
    ],
    actions: { review: "सीज़न का रिव्यू दें" },
    footnote: "आपको यह इसलिए मिला क्योंकि आपने DesiAuction पर {{season}} में हिस्सा लिया।",
  });
}

const SEASON_ASK: EmailTemplateSpec = {
  kind: "review.season_ask",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: [
    { id: "player", label: "To a player" },
    { id: "owner", label: "To a team owner" },
  ],
  actions: [{ id: "review", description: "Their own review link. Shown right after the opening." }],
  variables: [...ASK_VARIABLES, SEASON, ORG],
  locked: [],
  defaults: {
    en: { variants: { player: seasonAsk("en", "player"), owner: seasonAsk("en", "owner") } },
    hi: { variants: { player: seasonAsk("hi", "player"), owner: seasonAsk("hi", "owner") } },
  },
};

// --- Strangers: demo requests and bookings ---------------------------------------

const DEMO_NOTE =
  "Sent to somebody with no account, so always in English until they have one. Nothing they typed into the form is ever repeated back.";

const WHEN = text(
  "when",
  "The demo's time, in IST (“Tue 9 Sep, 7:00 pm IST”).",
  "Tue 9 Sep, 7:00 pm IST",
  "Tue 9 Sep, 7:00 pm IST",
);

const DEMO_REQUEST: EmailTemplateSpec = {
  kind: "demo.request_received",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [{ id: "start", description: "The sign-in page." }],
  variables: [],
  locked: [],
  note: `${DEMO_NOTE} The table of their choices is written by the code.`,
  defaults: {
    en: one(
      layout({
        subject: "We've got your demo request — DesiAuction",
        preheader: "We'll get back to you within one working day to fix a time.",
        heading: "We've got your demo request",
        paragraphs: [
          "Hello,",
          "Thanks for asking about a demo of DesiAuction. We'll get back to you within one working day to fix a time.",
        ],
        after: [
          "The demo is a live walkthrough of a real auction — squads, the bidding, the gavel, and the money afterwards — on a tournament we've already run, so you see the whole night rather than an empty screen.",
          "In a hurry? You don't have to wait for us: every tournament gets the full platform free during beta.",
          "Didn't ask for this? Somebody typed your address into our demo form. You can ignore this email — we won't write again unless you reply.",
        ],
        actions: { start: "Start free" },
        footnote: `You received this because this address was entered on our demo request form. Write to ${SUPPORT} if anything changes.`,
      }),
    ),
    hi: one(
      layout({
        subject: "आपकी डेमो रिक्वेस्ट हमें मिल गई — DesiAuction",
        preheader: "समय तय करने के लिए हम एक कामकाजी दिन के अंदर आपसे संपर्क करेंगे।",
        heading: "आपकी डेमो रिक्वेस्ट हमें मिल गई",
        paragraphs: [
          "नमस्ते,",
          "DesiAuction का डेमो माँगने के लिए धन्यवाद। समय तय करने के लिए हम एक कामकाजी दिन के अंदर आपसे संपर्क करेंगे।",
        ],
        after: [
          "डेमो में हम एक असली नीलामी शुरू से आख़िर तक दिखाते हैं — टीमें, बोली, हथौड़ा, और बाद में पैसों का हिसाब — एक ऐसे टूर्नामेंट पर जो हम पहले चला चुके हैं, ताकि आप खाली स्क्रीन की जगह पूरी रात देख सकें।",
          "जल्दी है? हमारा इंतज़ार करने की ज़रूरत नहीं: बीटा के दौरान हर टूर्नामेंट को पूरा प्लेटफ़ॉर्म मुफ़्त मिलता है।",
          "आपने यह नहीं माँगा? किसी ने हमारे डेमो फ़ॉर्म में आपका पता डाल दिया। आप इस मेल को अनदेखा कर सकते हैं — जब तक आप जवाब नहीं देंगे, हम दोबारा नहीं लिखेंगे।",
        ],
        actions: { start: "मुफ़्त शुरू करें" },
        footnote: `आपको यह इसलिए मिला क्योंकि हमारे डेमो रिक्वेस्ट फ़ॉर्म पर यह पता डाला गया था। कुछ भी बदले तो ${SUPPORT} पर लिखें।`,
      }),
    ),
  },
};

const MANAGE = { id: "manage", description: "Their booking page, to move or cancel the demo." };

const BOOKING_CONFIRMED: EmailTemplateSpec = {
  kind: "demo.booking_confirmed",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [MANAGE],
  variables: [WHEN],
  locked: [],
  note: `${DEMO_NOTE} The calendar invite and the booking table are written by the code.`,
  defaults: {
    en: one(
      layout({
        subject: "Your DesiAuction demo — {{when}}",
        preheader: "You're booked in for {{when}}. The calendar invite is attached.",
        heading: "Your demo is booked",
        paragraphs: ["Hello,", "You're booked in for {{when}}."],
        after: [
          "We'll walk through a real auction end to end — squads and purses, the bidding, the gavel, and the settlement afterwards. The calendar invite is attached.",
        ],
        actions: { manage: "Move or cancel" },
        footnote: "You received this because you booked a DesiAuction demo.",
      }),
    ),
    hi: one(
      layout({
        subject: "आपका DesiAuction डेमो — {{when}}",
        preheader: "आपका डेमो {{when}} के लिए बुक है। कैलेंडर इनवाइट साथ में लगा है।",
        heading: "आपका डेमो बुक हो गया है",
        paragraphs: ["नमस्ते,", "आपका डेमो {{when}} के लिए बुक है।"],
        after: [
          "हम एक असली नीलामी शुरू से आख़िर तक दिखाएँगे — टीमें और पर्स, बोली, हथौड़ा, और बाद में हिसाब-किताब। कैलेंडर इनवाइट साथ में लगा है।",
        ],
        actions: { manage: "समय बदलें या रद्द करें" },
        footnote: "आपको यह इसलिए मिला क्योंकि आपने DesiAuction डेमो बुक किया है।",
      }),
    ),
  },
};

const BOOKING_CANCELLED: EmailTemplateSpec = {
  kind: "demo.booking_cancelled",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [{ id: "rebook", description: "The demo scheduling page." }],
  variables: [WHEN],
  locked: [],
  note: DEMO_NOTE,
  defaults: {
    en: one(
      layout({
        subject: "Canceled: your DesiAuction demo — {{when}}",
        preheader: "The demo on {{when}} is canceled.",
        heading: "Your demo is canceled",
        paragraphs: ["Hello,", "The demo on {{when}} is canceled and nobody will call."],
        actions: { rebook: "Pick another time" },
        footnote:
          "You received this because a DesiAuction demo booked with this address was canceled.",
      }),
    ),
    hi: one(
      layout({
        subject: "रद्द: आपका DesiAuction डेमो — {{when}}",
        preheader: "{{when}} का डेमो रद्द कर दिया गया है।",
        heading: "आपका डेमो रद्द हो गया है",
        paragraphs: ["नमस्ते,", "{{when}} का डेमो रद्द कर दिया गया है, और कोई कॉल नहीं आएगी।"],
        actions: { rebook: "कोई और समय चुनें" },
        footnote:
          "आपको यह इसलिए मिला क्योंकि इस पते से बुक किया गया DesiAuction डेमो रद्द कर दिया गया।",
      }),
    ),
  },
};

const BOOKING_REMINDER: EmailTemplateSpec = {
  kind: "demo.booking_reminder",
  format: "layout",
  editable: true,
  editableFields: LAYOUT_FIELDS,
  languages: ["en", "hi"],
  variants: [
    { id: "day_before", label: "The day before" },
    { id: "hour_before", label: "An hour before" },
  ],
  actions: [MANAGE],
  variables: [WHEN],
  locked: [],
  note: DEMO_NOTE,
  defaults: {
    en: {
      variants: {
        day_before: layout({
          subject: "Tomorrow: your DesiAuction demo — {{when}}",
          preheader: "We're speaking {{when}}.",
          heading: "Your demo is tomorrow",
          paragraphs: [
            "Hello,",
            "A reminder that we're speaking {{when}}. We'll call the number you gave us.",
          ],
          actions: { manage: "Can't make it? Move or cancel" },
          footnote: "You received this because you booked a DesiAuction demo.",
        }),
        hour_before: layout({
          subject: "In an hour: your DesiAuction demo",
          preheader: "We're calling in about an hour.",
          heading: "Your demo is in an hour",
          paragraphs: ["Hello,", "We're calling in about an hour, at {{when}}."],
          actions: { manage: "Can't make it? Move or cancel" },
          footnote: "You received this because you booked a DesiAuction demo.",
        }),
      },
    },
    hi: {
      variants: {
        day_before: layout({
          subject: "कल: आपका DesiAuction डेमो — {{when}}",
          preheader: "हमारी बात {{when}} होगी।",
          heading: "आपका डेमो कल है",
          paragraphs: [
            "नमस्ते,",
            "याद दिला दें कि हमारी बात {{when}} होगी। हम आपके दिए नंबर पर कॉल करेंगे।",
          ],
          actions: { manage: "नहीं आ पाएँगे? समय बदलें या रद्द करें" },
          footnote: "आपको यह इसलिए मिला क्योंकि आपने DesiAuction डेमो बुक किया है।",
        }),
        hour_before: layout({
          subject: "एक घंटे में: आपका DesiAuction डेमो",
          preheader: "हम लगभग एक घंटे में कॉल करेंगे।",
          heading: "आपका डेमो एक घंटे में है",
          paragraphs: ["नमस्ते,", "हम लगभग एक घंटे में, {{when}} पर, कॉल करेंगे।"],
          actions: { manage: "नहीं आ पाएँगे? समय बदलें या रद्द करें" },
          footnote: "आपको यह इसलिए मिला क्योंकि आपने DesiAuction डेमो बुक किया है।",
        }),
      },
    },
  },
};

// --- A problem report's receipt -----------------------------------------------------

const REPORT_RECEIVED: EmailTemplateSpec = {
  kind: "support.report_received",
  format: "plain",
  editable: true,
  editableFields: PLAIN_FIELDS,
  languages: ["en", "hi"],
  variants: DEFAULT_VARIANT,
  actions: [],
  variables: [
    text(
      "screenshotClause",
      "How the sentence ends — “so we can look at it.” or, with a screenshot, “and the screenshot you sent.”",
      "and the screenshot you sent.",
      ", और आपका भेजा स्क्रीनशॉट भी।",
      { computed: true },
    ),
  ],
  locked: [],
  note: "Plain text, sent to a signed-in person's own verified address. What they typed in the report is never repeated back.",
  defaults: {
    en: one(
      plain("We've got your report — DesiAuction", [
        "Hi,",
        "Thanks for telling us. Your report has reached the team, with the page you were on\n{{screenshotClause}}",
        "We read every report. If we need more detail, or once it's fixed, we'll write back\nto this address.",
        `If it's urgent — an auction is live right now — write to ${SUPPORT} and say so\nin the subject line.`,
        "— DesiAuction",
      ]),
    ),
    hi: one(
      plain("आपकी रिपोर्ट हमें मिल गई — DesiAuction", [
        "नमस्ते,",
        "बताने के लिए धन्यवाद। आपकी रिपोर्ट, आप जिस पेज पर थे उसके साथ, हमारी टीम तक पहुँच गई है{{screenshotClause}}",
        "हम हर रिपोर्ट पढ़ते हैं। अगर हमें और जानकारी चाहिए होगी, या जब यह ठीक हो जाएगा, तो हम इसी पते पर जवाब देंगे।",
        `अगर मामला ज़रूरी है — अभी कोई नीलामी चल रही है — तो ${SUPPORT} पर लिखें और सब्जेक्ट लाइन में यह बताएँ।`,
        "— DesiAuction",
      ]),
    ),
  },
};

// --- Our own staff: English, plain text, not editable -----------------------------------

function staff(
  kind: EmailNotificationKind,
  subject: string,
  paragraphs: readonly string[],
  variables: readonly [string, string, string][],
): EmailTemplateSpec {
  return {
    kind,
    format: "plain",
    editable: false,
    editableFields: [],
    languages: ["en"],
    variants: DEFAULT_VARIANT,
    actions: [],
    variables: variables.map(([name, description, sample]) =>
      text(name, description, sample, sample, { computed: true, whenEmpty: "blank" }),
    ),
    locked: [],
    note: "Our own notice, to the support mailbox. English, plain text, and not editable — it is a record of what somebody sent us.",
    defaults: { en: one(plain(subject, paragraphs)) },
  };
}

const STAFF_DEMO = staff(
  "staff.demo_request",
  "Demo request — {{orgName}} ({{size}})",
  [
    "{{name}} · {{phone}}{{emailClause}}\n{{orgName}} — {{size}}\n{{auctionLine}}\nPrefers: {{window}}\nCame from: {{source}}",
    "{{note}}",
    "{{deskUrl}}",
  ],
  [
    ["name", "Who asked.", "Rohan Mehta"],
    ["phone", "Their phone.", "+919812345678"],
    ["emailClause", "“ · their address”, when they gave one.", " · rohan@example.com"],
    ["orgName", "Their organization.", "Malad Cricket Club"],
    ["size", "The tournament size they chose.", "8–16 teams"],
    ["auctionLine", "Their auction date, or that there is none yet.", "Auction: 2026-10-04"],
    ["window", "When they prefer to talk.", "weekday evenings"],
    ["source", "Where the form was.", "landing"],
    ["note", "Their note, or “(no note)”.", "(no note)"],
    ["deskUrl", "The demo desk.", "https://desiauction.in/admin/demos#01J"],
  ],
);

const STAFF_REPORT = staff(
  "staff.problem_report",
  "[Report] {{category}} — {{summary}}",
  [
    "{{category}}, from {{reporter}}\n{{replyLine}}",
    "Page: {{pageUrl}}{{contextBlock}}",
    "{{description}}",
    "{{screenshotLine}}",
    "{{deskUrl}}",
  ],
  [
    ["category", "What kind of problem.", "Something is broken"],
    ["summary", "The description's first line.", "The bid button did nothing"],
    ["reporter", "Who reported it.", "Arjun (01J…)"],
    ["replyLine", "The reply address, or that there is none.", "No reply address given."],
    ["pageUrl", "The page they were on.", "https://desiauction.in/home"],
    [
      "contextBlock",
      "The browser context, when there is any.",
      "\n\nContext:\n  viewport: 390x844",
    ],
    ["description", "What they wrote.", "The bid button did nothing."],
    ["screenshotLine", "Whether a screenshot is attached.", "No screenshot."],
    ["deskUrl", "The reports desk.", "https://desiauction.in/admin/reports#01J"],
  ],
);

const STAFF_REVIEW = staff(
  "staff.review_arrived",
  "[Review] {{rating}}/5 from {{personName}}",
  [
    "{{rating}}/5 — {{personLine}}\n{{quoteLine}}",
    "What went well:\n{{wentWell}}",
    "What to improve:\n{{improve}}",
    "{{deskUrl}}",
  ],
  [
    ["rating", "The rating, 1 to 5.", "5"],
    ["personName", "Who wrote it, or “a customer”.", "Rohan"],
    ["personLine", "Who wrote it, or that we have no name.", "Rohan"],
    ["quoteLine", "Whether we may quote it, and how it is signed.", "Not for quoting."],
    ["wentWell", "What went well.", "(nothing written)"],
    ["improve", "What to improve.", "(nothing written)"],
    ["deskUrl", "The reviews desk.", "https://desiauction.in/admin/reviews"],
  ],
);

const STAFF_PASS = staff(
  "staff.pass_request",
  "[Pass] {{season}} asks for {{passName}}",
  [
    "{{season}} ({{orgName}}) asks to move from {{currentPass}} to {{passName}}.",
    "Asked by: {{requesterLine}}",
    "Their note:\n{{noteText}}",
    "Answer it: {{deskUrl}}",
  ],
  [
    ["season", "The season.", "Malad Premier League 2026"],
    ["orgName", "Its club.", "Malad Cricket Club"],
    ["currentPass", "The pass it is on.", "Free"],
    ["passName", "The pass it asks for.", "Pro Pass"],
    [
      "requesterLine",
      "Who asked, and their email when we have one.",
      "Priya Shah · priya@example.com",
    ],
    ["noteText", "What they wrote, or that they wrote nothing.", "(nothing written)"],
    ["deskUrl", "The passes desk.", "https://desiauction.in/admin/passes"],
  ],
);

// --- The registry --------------------------------------------------------------------

export const EMAIL_TEMPLATES: Readonly<Record<EmailNotificationKind, EmailTemplateSpec>> = {
  "auth.email_code": EMAIL_CODE,
  "security.phone_changed": PHONE_CHANGED,
  "security.email_changed": EMAIL_CHANGED,
  "security.admin_action": ADMIN_ACTION,
  "security.passkey_changed": PASSKEY_CHANGED,
  "security.account_deletion": ERASURE,
  "registration.received": RECEIVED,
  "registration.approved": decision("registration.approved", {
    en: {
      subject: "You're in — {{season}}",
      heading: "You're in the auction pool",
      lines: [
        "{{orgName}} approved your registration for {{season}}. You're in the player pool for auction day, and we'll email you the moment a team buys you.",
      ],
    },
    hi: {
      subject: "आप चुन लिए गए — {{season}}",
      heading: "आप नीलामी की सूची में हैं",
      lines: [
        "{{orgName}} ने {{season}} के लिए आपका रजिस्ट्रेशन मंज़ूर कर दिया है। नीलामी के दिन आप खिलाड़ियों की सूची में हैं, और कोई टीम आपको ख़रीदते ही हम आपको ईमेल करेंगे।",
      ],
    },
  }),
  "registration.waitlisted": decision("registration.waitlisted", {
    en: {
      subject: "You're on the waitlist for {{season}}",
      heading: "You're on the waitlist",
      lines: [
        "{{orgName}} has put your registration for {{season}} on the waitlist. If a place opens they move players up, and we'll email you if that happens.",
      ],
    },
    hi: {
      subject: "{{season}} के लिए आप वेटलिस्ट पर हैं",
      heading: "आप वेटलिस्ट पर हैं",
      lines: [
        "{{orgName}} ने {{season}} के लिए आपका रजिस्ट्रेशन वेटलिस्ट पर रखा है। जगह खाली होने पर वे खिलाड़ियों को आगे बढ़ाते हैं, और ऐसा होने पर हम आपको ईमेल करेंगे।",
      ],
    },
  }),
  "registration.rejected": decision(
    "registration.rejected",
    {
      en: {
        subject: "Your registration for {{season}} wasn't approved",
        heading: "Your registration wasn't approved",
        lines: [
          "{{orgName}} didn't approve your registration for {{season}}.",
          "The reason given: {{reason}}.",
          "Your details stay on your account, so registering for another season takes a minute.",
        ],
      },
      hi: {
        subject: "{{season}} के लिए आपका रजिस्ट्रेशन मंज़ूर नहीं हुआ",
        heading: "आपका रजिस्ट्रेशन मंज़ूर नहीं हुआ",
        lines: [
          "{{orgName}} ने {{season}} के लिए आपका रजिस्ट्रेशन मंज़ूर नहीं किया।",
          "बताई गई वजह: {{reason}}।",
          "आपकी जानकारी आपके अकाउंट में बनी रहती है, इसलिए किसी और सीज़न के लिए रजिस्टर करने में बस एक मिनट लगेगा।",
        ],
      },
    },
    [
      text(
        "reason",
        "The organizer's reason, in the player's words (a fixed list, translated).",
        "the season is full",
        "सीज़न की सभी जगहें भर गई हैं",
        { computed: true },
      ),
    ],
  ),
  "registration.withdrawn": decision("registration.withdrawn", {
    en: {
      subject: "Your registration for {{season}} was withdrawn",
      heading: "Your registration was withdrawn",
      lines: [
        "Your registration for {{season}} was withdrawn. You can register again while registration is open.",
      ],
    },
    hi: {
      subject: "{{season}} के लिए आपका रजिस्ट्रेशन वापस ले लिया गया",
      heading: "आपका रजिस्ट्रेशन वापस ले लिया गया",
      lines: [
        "{{season}} के लिए आपका रजिस्ट्रेशन वापस ले लिया गया है। रजिस्ट्रेशन खुला रहने तक आप फिर से रजिस्टर कर सकते हैं।",
      ],
    },
  }),
  "registration.restored": decision("registration.restored", {
    en: {
      subject: "Your registration for {{season}} is back under review",
      heading: "Back under review",
      lines: [
        "Your registration for {{season}} is back under review. We'll email you as soon as {{orgName}} decides.",
      ],
    },
    hi: {
      subject: "{{season}} के लिए आपका रजिस्ट्रेशन फिर से जाँच में है",
      heading: "फिर से जाँच में",
      lines: [
        "{{season}} के लिए आपका रजिस्ट्रेशन फिर से जाँच में है। {{orgName}} के फ़ैसला करते ही हम आपको ईमेल करेंगे।",
      ],
    },
  }),
  "club.welcome": CLUB_WELCOME,
  "club.invite": CLUB_INVITE,
  "club.member_joined": CLUB_MEMBER_JOINED,
  "plan.requested": PLAN_REQUESTED,
  "plan.answered": PLAN_ANSWERED,
  "registration.first": REGISTRATION_FIRST,
  "registration.digest": REGISTRATION_DIGEST,
  "season.held": SEASON_HELD,
  "season.released": SEASON_RELEASED,
  "auction.schedule": AUCTION_SCHEDULE,
  "owner.invite": OWNER_INVITE,
  "auction.owners_ready": OWNERS_READY,
  "auction.reminder": AUCTION_REMINDER,
  "auction.results": AUCTION_RESULTS,
  "auction.sold": SOLD,
  "auction.unsold": UNSOLD,
  "auction.owner_summary": OWNER_SUMMARY,
  "team.appointed": APPOINTED,
  "team.squad_sheet": SQUAD_SHEET,
  "lineup.announced": LINEUP,
  "schedule.published": SCHEDULE_PUBLISHED,
  "fixture.changed": FIXTURE_CHANGED,
  "match.day": MATCH_DAY,
  "match.toss_reminder": TOSS_REMINDER,
  "match.result": matchNoticeTemplate("match.result"),
  "match.confirm_request": matchNoticeTemplate("match.confirm_request"),
  "player.claim_invite": PLAYER_CLAIM_INVITE,
  "player.claim_offer": PLAYER_CLAIM_OFFER,
  "match.award": matchNoticeTemplate("match.award"),
  "season.champion": SEASON_CHAMPION,
  "finance.document.issued": FINANCE,
  "review.platform_ask": PLATFORM_ASK,
  "review.season_ask": SEASON_ASK,
  "demo.request_received": DEMO_REQUEST,
  "demo.booking_confirmed": BOOKING_CONFIRMED,
  "demo.booking_cancelled": BOOKING_CANCELLED,
  "demo.booking_reminder": BOOKING_REMINDER,
  "support.report_received": REPORT_RECEIVED,
  "staff.demo_request": STAFF_DEMO,
  "staff.problem_report": STAFF_REPORT,
  "staff.review_arrived": STAFF_REVIEW,
  "staff.pass_request": STAFF_PASS,
};

export function emailTemplateOf(kind: EmailNotificationKind): EmailTemplateSpec {
  return EMAIL_TEMPLATES[kind];
}

export function isEmailTemplateKind(kind: string): kind is EmailNotificationKind {
  return Object.prototype.hasOwnProperty.call(EMAIL_TEMPLATES, kind);
}
