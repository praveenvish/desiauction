/**
 * WHAT AN ORGANIZER CONFIRMS BY ADDING A PLAYER'S PHOTO (audit CONT-Q3).
 *
 * When anyone other than the player attaches a photo, the server records the
 * consent as `organizer_upload_attestation` (server/media/actions.ts). Until
 * this sentence, the organizer was never shown what they were attesting to:
 * the attestation was implied by the act of uploading. Shown beside the
 * single-photo uploader and the bulk photo import, and worded to agree with
 * the Privacy Policy (content/legal.ts: "What becomes public", "Children").
 */
export const ORGANIZER_PHOTO_ATTESTATION =
  "By adding a photo, you confirm that the player — or, for a player under 18, their parent or guardian — has agreed to it being used for this season. We record that you confirmed this. A photo appears on public pages only once the season is published and the player is a confirmed adult. Removing it withdraws that consent and deletes the file.";
