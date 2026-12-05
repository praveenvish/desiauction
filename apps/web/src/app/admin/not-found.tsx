import { ButtonLink, ErrorState } from "@desiauction/ui";
import type { Metadata } from "next";

import { PageTitleHidden } from "../../components/shell/page-title";

/**
 * Admin-scoped 404. The Demos tab is ALWAYS visible by design (the tab strip
 * must not leak which grants the viewer holds), so an administrator without
 * `platform:demo` lands here from a first-party tab — and the marketing 404's
 * "the link was mistyped" called a deliberate click a typo, inside an ops
 * console, under LOST BALL art. Same fail-closed posture, honest words: this
 * copy neither confirms nor denies what exists behind the gate, it names the
 * one mechanism (a separate grant) that governs every desk here.
 */
// Next adds `noindex` on a 404; drop the root's second robots tag (CONT-N3).
export const metadata: Metadata = { robots: null };

export default function AdminNotFound() {
  return (
    <main>
      {/* The identity bar derives its title from the URL, so a 404 under
          /admin/moderation still said "Moderation" over this page — naming the
          very desk the copy below is careful not to confirm. The body's h1 is
          the only heading, as on the root 404. */}
      <PageTitleHidden />
      <ErrorState
        headingLevel={1}
        title="Nothing to show here"
        description="This address doesn't resolve for your account — administration desks sit behind their own grants, and a page you can't read answers the same way as a page that doesn't exist."
        actions={
          <ButtonLink href="/admin" variant="secondary">
            Back to overview
          </ButtonLink>
        }
      />
    </main>
  );
}
