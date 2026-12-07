// The one workflow that may publish (standard library only). `.github/workflows/release.yml` must be exactly the text below, with each action
// pinned to a full commit hash and its version in a comment. Anything else in that file, and any way to publish in another workflow, fails the
// package check. To change the release workflow, change both files in reviewed pull requests.
//
// What the text holds: it starts on a push to main only; it does nothing unless the repository variable RELEASE_ENABLED is "true"; release-please
// opens the release pull request and, once that is merged, creates the tag and the GitHub Release; the checks and the emulator tests then run
// on that commit and pack both packages (the function kit with its shrinkwrap); and only then, in the protected environment `npm-publish`, the
// library and then the function kit are published with trusted publishing (no stored token), each under the tag its publishConfig names. The job that may ask for an identity token checks out no code and installs nothing from the repository.

export const RELEASE_WORKFLOW = 'release.yml';

export const RELEASE_TEXT = `name: release

on:
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: release
  cancel-in-progress: false

jobs:
  release:
    if: github.repository == 'dackers86/stripe-firestore-sync-kit' && vars.RELEASE_ENABLED == 'true'
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions:
      contents: write
      issues: write
      pull-requests: write
    outputs:
      created: \${{ steps.release.outputs.release_created }}
      sha: \${{ steps.release.outputs.sha }}
    steps:
      - id: release
        uses: googleapis/release-please-action@PIN
        with:
          config-file: release-please-config.json
          manifest-file: .release-please-manifest.json

  test:
    needs: release
    if: needs.release.outputs.created == 'true'
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@PIN
        with:
          ref: \${{ needs.release.outputs.sha }}
          persist-credentials: false
      - uses: actions/setup-node@PIN
        with:
          node-version: 22
          package-manager-cache: false
      - uses: actions/setup-java@PIN
        with:
          distribution: temurin
          java-version: '21'
      - run: npm ci
      - run: npm run ci
      - run: npm run test:emulator
      - run: npm pack --ignore-scripts
      - run: npm run kit:shrinkwrap
      - run: npm pack --ignore-scripts ./function-kit
      - uses: actions/upload-artifact@PIN
        with:
          name: package
          path: '*.tgz'
          if-no-files-found: error
          retention-days: 7

  publish:
    needs: [release, test]
    if: needs.release.outputs.created == 'true'
    runs-on: ubuntu-latest
    timeout-minutes: 10
    environment: npm-publish
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/download-artifact@PIN
        with:
          name: package
      - uses: actions/setup-node@PIN
        with:
          node-version: 24
          package-manager-cache: false
      - run: npm publish ./dacks_developer-stripe-firestore-sync-kit-*.tgz --access public
      - run: npm publish ./dacks_developer-stripe-firestore-sync-function-kit-*.tgz --access public
`;

/** An action pinned by a full commit hash, with the version in a comment: the only form of `uses:` the release workflow takes. */
const PINNED = /@[0-9a-f]{40} # v\d+\.\d+\.\d+$/gm;

/** -> [problem strings] for the text of the release workflow: empty only when it is the text above with every action pinned. */
export function evaluateReleaseWorkflow(file, text) {
  const normal = text.replace(/\r\n/g, '\n').replace(PINNED, '@PIN');
  const pins = text.match(PINNED)?.length ?? 0;
  const wanted = RELEASE_TEXT.match(/@PIN$/gm).length;
  if (normal === RELEASE_TEXT && pins === wanted) return [];
  const a = normal.split('\n');
  const b = RELEASE_TEXT.split('\n');
  const at = b.findIndex((line, i) => line !== a[i]);
  return [
    `${file} is not the reviewed release workflow with every action pinned (first difference at line ${String((at < 0 ? b.length : at) + 1)})`,
  ];
}
