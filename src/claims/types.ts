/**
 * The two Firebase Auth calls the claims hook uses. The `Auth` object of `firebase-admin` has both, so the package never imports
 * `firebase-admin` itself: the caller passes in an Auth it already created.
 */
export interface ClaimsAuth {
  getUser(
    uid: string,
  ): Promise<{ readonly customClaims?: Readonly<Record<string, unknown>> | undefined }>;
  /** Replaces ALL of the user's custom claims; `null` clears them. */
  setCustomUserClaims(uid: string, claims: Record<string, unknown> | null): Promise<void>;
}
