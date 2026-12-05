"use client";

import { Button, Field, IconPhone, IconTile, Pill, useToast } from "@desiauction/ui";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";

import {
  confirmPhoneChangeAction,
  requestPhoneChangeAction,
  type PhoneChangeState,
} from "../../server/auth/actions";
import { formatPhone } from "../../lib/format-phone";

/**
 * Moving the one credential this product has.
 *
 * Kept behind a disclosure rather than sitting open on the page: this is the
 * single change that can take an account away from somebody, and a form that
 * looks as routine as "display name" invites a mis-tap. Opening it is a
 * deliberate act, and the copy says what will happen before the field appears.
 *
 * ALSO THE ATTACH FORM. Since 0062 an account can be anchored by an email and
 * hold no number at all, and `current` is null for it. That is the same server
 * flow — `confirmPhoneChange` writes a first number exactly as it writes a next
 * one — but it is not the same SENTENCE: nothing is being taken away and no old
 * handset gets a warning text, so promising either would be a lie. Only the
 * words change here.
 */
export function PhoneChange({
  current,
  phoneCodes = true,
}: {
  current: string | null;
  /**
   * Phone codes can be sent (OTP_PROVIDER is not `none`). Without them a
   * number can be neither added nor changed, so no button promises either.
   */
  phoneCodes?: boolean;
}) {
  const attaching = current === null;
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [requested, request, requesting] = useActionState<PhoneChangeState, FormData>(
    requestPhoneChangeAction,
    { step: "idle" },
  );
  const [confirmed, confirm, confirming] = useActionState<PhoneChangeState, FormData>(
    confirmPhoneChangeAction,
    { step: "idle" },
  );
  const announced = useRef(false);

  useEffect(() => {
    if (confirmed.done === true && !announced.current) {
      announced.current = true;
      toast({
        tone: "success",
        title: attaching ? "Mobile number added" : "Mobile number changed",
      });
      setOpen(false);
      // The session's own copy of the phone is now stale, and it is printed at
      // the top of this very card.
      router.refresh();
    }
  }, [attaching, confirmed.done, router, toast]);

  // The row is always there — what the number is, and the one button that
  // opens the change. The form appears under it only when asked for.
  const head = (
    <div className="acct-contact-head">
      <IconTile icon={<IconPhone />} tone="gold" size="sm" />
      <div className="acct-contact-text">
        <span className="acct-contact-label">Mobile number</span>
        {attaching ? (
          <span className="acct-contact-value acct-contact-empty">Not added yet</span>
        ) : (
          <span className="acct-contact-value">
            <span data-private>{formatPhone(current)}</span>{" "}
            <Pill tone="green" dot>
              Verified
            </Pill>
          </span>
        )}
      </div>
      {!open && phoneCodes ? (
        <Button
          type="button"
          variant="secondary"
          size="touch"
          data-testid="open-phone-change"
          onClick={() => {
            setOpen(true);
          }}
        >
          {attaching ? "Add mobile number" : "Change mobile number"}
        </Button>
      ) : null}
    </div>
  );

  if (!phoneCodes) {
    return (
      <div className="phone-change acct-contact">
        {head}
        <p className="acct-flow-note" data-testid="phone-codes-off">
          {attaching
            ? "A mobile number can’t be added while sign-in codes go by email only — give yours on a season’s registration form instead."
            : "Your mobile number can’t be changed while sign-in codes go by email only."}
        </p>
      </div>
    );
  }

  if (!open) {
    return <div className="phone-change acct-contact">{head}</div>;
  }

  const onCodeStep = requested.step === "code" && confirmed.done !== true;

  return (
    <div className="phone-change acct-contact" data-testid="phone-change">
      {head}
      <div className="acct-contact-flow">
        <h3 className="acct-flow-title">
          {attaching ? "Add mobile number" : "Change mobile number"}
        </h3>
        <p className="acct-flow-note">
          {/* Said before the field, not after the mistake. Sign-in is phone-first,
            so this is not a contact detail — it is the credential. */}
          {attaching ? (
            <>
              You&rsquo;ll be able to sign in with this number as well as your email, and it&rsquo;s
              what organizers need to enter you in a season.
            </>
          ) : (
            <>
              You sign in with this number. After the change,{" "}
              <span data-private>{formatPhone(current)}</span> will no longer sign in to this
              account, and we will text it to say so.
            </>
          )}
        </p>
        {onCodeStep ? (
          <form action={confirm} className="acct-flow-form">
            {/* The number being confirmed — the confirm action's own state has
              never seen it (see confirmPhoneChangeAction). */}
            <input type="hidden" name="phone" value={requested.phone ?? ""} />
            <p className="acct-flow-note">
              We sent a code to <span data-private>{formatPhone(requested.phone ?? "")}</span>.
              Enter it to finish.
            </p>
            <Field
              label="Six-digit code"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              data-testid="phone-change-code"
              {...(confirmed.error !== undefined ? { error: confirmed.error } : {})}
            />
            <Button
              type="submit"
              size="touch"
              disabled={confirming}
              data-testid="phone-change-confirm"
            >
              {confirming ? "Checking…" : "Confirm new number"}
            </Button>
          </form>
        ) : (
          <form action={request} className="acct-flow-form">
            <Field
              label="New mobile number"
              name="phone"
              inputMode="tel"
              autoComplete="tel"
              required
              data-testid="phone-change-input"
              data-private
              {...(requested.error !== undefined ? { error: requested.error } : {})}
            />
            <Button
              type="submit"
              size="touch"
              disabled={requesting}
              data-testid="phone-change-send"
            >
              {requesting ? "Sending…" : "Send code to new number"}
            </Button>
          </form>
        )}
        <Button
          type="button"
          variant="ghost"
          size="touch"
          onClick={() => {
            setOpen(false);
          }}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
