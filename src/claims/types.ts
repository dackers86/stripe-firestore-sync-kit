/**
 * The two Firebase Auth calls the claims hook uses. The `Auth` object of `firebase-admin` has both, so the package never imports
 * `firebase-admin` itself: the caller passes in an Auth it already created. A project-level `getAuth()` does not see the users of an Identity Platform tenant:
 * for such a user `getUser` answers `auth/user-not-found`, so no claim is set or cleared. With tenants, pass the Auth of the user's tenant
 * (`getAuth().tenantManager().authForTenant(id)`).
 */
export interface ClaimsAuth {
  getUser(
    uid: string,
  ): Promise<{ readonly customClaims?: Readonly<Record<string, unknown>> | undefined }>;
  /** Replaces ALL of the user's custom claims; `null` clears them. */
  setCustomUserClaims(uid: string, claims: Record<string, unknown> | null): Promise<void>;
}
