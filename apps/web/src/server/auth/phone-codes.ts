import { env } from "../../env";

/**
 * Whether a code can be sent to a phone at all — false while sign-in is by
 * email alone (OTP_PROVIDER=none). Read from the SERVER's environment, never
 * from a client flag: what a registration may skip depends on it (audit
 * 2026-12, registration while phone codes are off).
 */
export function phoneCodesOn(): boolean {
  return env.OTP_PROVIDER !== "none";
}
