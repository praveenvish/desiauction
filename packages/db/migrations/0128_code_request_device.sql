-- WHO ASKED FOR A SIGN-IN CODE, not only for whom (audit 2026-12, SEC-04).
--
-- The five-an-hour cap on sign-in codes was counted per phone (or mailbox) no
-- matter who asked, so a stranger who typed an owner's number into the login
-- form five times used up the owner's allowance: their own next request was
-- refused for up to an hour. The cap now counts per REQUESTER - the address
-- the request came from (request_ip, already stored) plus the browser that
-- asked - with a much higher per-number ceiling kept as the cost backstop.
--
-- `request_device` is a one-way hash of a random per-browser cookie, never the
-- cookie itself (or `person:<id>` for a code that proves a change to a
-- signed-in account). Nullable: rows minted before this column, and callers that pass
-- none, count as one shared requester - exactly the old behaviour. It ages
-- out with the codes, like request_ip.
ALTER TABLE "otp_codes" ADD COLUMN "request_device" text;
--> statement-breakpoint
ALTER TABLE "email_verifications" ADD COLUMN "request_device" text;
