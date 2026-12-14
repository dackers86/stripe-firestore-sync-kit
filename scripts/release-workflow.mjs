// The one workflow that may publish (standard library only). `.github/workflows/release.yml` must be exactly the text below, with each action
// pinned to a full commit hash and its version in a comment. Anything else in that file, and any way to publish in another workflow, fails the
// package check. To change the release workflow, change both files in reviewed pull requests.
//
// What the text holds: it starts on a push to main only; it does nothing unless the repository variable RELEASE_ENABLED is "true"; release-please
// opens the release pull request and, once that is merged, creates the tag and the GitHub Release; the checks and the emulator tests then run
// on that commit, and the one package is packed with the shrinkwrap of its runtime dependencies; and only then, in the protected environment
// `npm-publish`, the package is published with trusted publishing (no stored token) and provenance, under the tag `latest` given on the
// command line (a tarball file is not published under the tag in its publishConfig), and `next` is then moved to the same version, so `next`
// never points below `latest`. That job uses npm 11.21.3, as dist-tag changes through trusted publishing need npm 11.21.0 or later. The job
// that may ask for an identity token checks out no code and installs nothing from the repository.
//
// A second path is started by hand (workflow_dispatch) and never runs release-please. It builds an existing version tag that is on main and
// whose package.json holds that version, runs the same checks, packs the package and fails unless the uncompressed tar of the tarball has the sha256
// given as input (the gzip file itself differs between macOS and Linux for the same package).
// Only when the `publish` input is true, and again in the environment `npm-publish`, does it publish that same tarball, under the npm tag
// the `dist_tag` input names (`latest` by default, or `next`): a tarball file is published under the tag given on the command line, not the
// one in its publishConfig. Publishing under `latest` also moves `next` to the same version, so `next` never points below `latest`. The
// `verbose` input, off by default, makes npm log those requests in detail.
//
// Both publish jobs refuse unless a deployed run is recorded as passed for the exact package: the by-hand path takes the sha256 of the
// package's uncompressed tar as the `deployed_run_sha256` input, the push path takes it from the repository variable DEPLOYED_RUN_SHA256, and
// each compares it with the uncompressed tar of the package built in the run (the same on every machine, unlike the gzip file) before npm runs.

export const RELEASE_WORKFLOW = 'release.yml';

export const RELEASE_TEXT = `name: release

on:
  push:
    branches: [main]
  workflow_dispatch:
    inputs:
      tag:
        description: Version tag on main to build, such as v0.1.2
        required: true
        type: string
      expected_sha256:
        description: sha256 of the uncompressed tar of the packed package (gzip -dc <file>.tgz | sha256sum)
        required: true
        type: string
      deployed_run_sha256:
        description: sha256 of the uncompressed tar of the package that a deployed run passed for; needed to publish
        required: false
        type: string
        default: ''
      publish:
        description: Publish the tarball once it is built and checked
        required: false
        type: boolean
        default: false
      verbose:
        description: Log npm's publish and dist-tag requests in detail
        required: false
        type: boolean
        default: false
      dist_tag:
        description: npm tag to publish under; latest also moves next to the same version
        required: false
        type: choice
        options: [latest, next]
        default: latest

permissions:
  contents: read

concurrency:
  group: release
  cancel-in-progress: false

jobs:
  release:
    if: github.event_name == 'push' && github.repository == 'dackers86/stripe-firestore-sync-kit' && vars.RELEASE_ENABLED == 'true'
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions:
      contents: write
      issues: write
      pull-requests: write
    outputs:
      created: \${{ steps.release.outputs.release_created }}
      sha: \${{ steps.release.outputs.sha }}
      version: \${{ steps.release.outputs.version }}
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
      - run: npm run kit:shrinkwrap
      - run: npm pack --ignore-scripts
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
      - env:
          DEPLOYED: \${{ vars.DEPLOYED_RUN_SHA256 }}
          VERSION: \${{ needs.release.outputs.version }}
        run: |
          [[ "$DEPLOYED" =~ ^[0-9a-f]{64}$ ]] || { echo "::error::no deployed run is recorded as passed for this package: give the sha256 of its uncompressed tar"; exit 1; }
          actual="$(gzip -dc "dacks_developer-stripe-firestore-sync-kit-$VERSION.tgz" | sha256sum | cut -d ' ' -f 1)"
          test "$actual" = "$DEPLOYED" || { echo "::error::the uncompressed tar of this package has sha256 $actual, not $DEPLOYED, the one a deployed run passed for"; exit 1; }
      - uses: actions/setup-node@PIN
        with:
          node-version: 24
          package-manager-cache: false
      - run: npm install --global --ignore-scripts npm@11.21.3
      - run: npm publish ./dacks_developer-stripe-firestore-sync-kit-*.tgz --access public --provenance --tag latest
      - env:
          VERSION: \${{ needs.release.outputs.version }}
        run: npm dist-tag add "@dacks_developer/stripe-firestore-sync-kit@$VERSION" next

  tag-build:
    if: github.event_name == 'workflow_dispatch' && github.repository == 'dackers86/stripe-firestore-sync-kit' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    timeout-minutes: 30
    outputs:
      version: \${{ steps.tag.outputs.version }}
    steps:
      - id: tag
        env:
          TAG: \${{ inputs.tag }}
          EXPECTED: \${{ inputs.expected_sha256 }}
        run: |
          [[ "$TAG" =~ ^v0\\.[0-9]+\\.[0-9]+$ ]] || { echo "::error::tag must be v0.<minor>.<patch>"; exit 1; }
          [[ "$EXPECTED" =~ ^[0-9a-f]{64}$ ]] || { echo "::error::expected_sha256 must be 64 lower-case hex digits"; exit 1; }
          echo "version=\${TAG#v}" >> "$GITHUB_OUTPUT"
      - uses: actions/checkout@PIN
        with:
          ref: refs/tags/\${{ inputs.tag }}
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@PIN
        with:
          node-version: 22
          package-manager-cache: false
      - uses: actions/setup-java@PIN
        with:
          distribution: temurin
          java-version: '21'
      - env:
          TAG: \${{ inputs.tag }}
          VERSION: \${{ steps.tag.outputs.version }}
        run: |
          commit="$(git rev-parse --verify --quiet "refs/tags/$TAG^{commit}")" || { echo "::error::tag $TAG does not exist"; exit 1; }
          git merge-base --is-ancestor "$commit" origin/main || { echo "::error::$TAG is not on main"; exit 1; }
          test "$(node -p 'require("./package.json").version')" = "$VERSION" || { echo "::error::package.json version is not $VERSION"; exit 1; }
          echo "$TAG is $commit on main, version $VERSION"
      - run: npm ci
      - run: npm run ci
      - run: npm run test:emulator
      - run: npm run kit:shrinkwrap
      - run: npm pack --ignore-scripts
      - env:
          VERSION: \${{ steps.tag.outputs.version }}
        run: |
          file="dacks_developer-stripe-firestore-sync-kit-$VERSION.tgz"
          echo "$file: sha256 of the uncompressed tar $(gzip -dc "$file" | sha256sum | cut -d ' ' -f 1), $(tar -tzf "$file" | wc -l) files"
      - uses: actions/upload-artifact@PIN
        with:
          name: tag-package
          path: '*.tgz'
          if-no-files-found: error
          retention-days: 7
      - env:
          EXPECTED: \${{ inputs.expected_sha256 }}
          VERSION: \${{ steps.tag.outputs.version }}
        run: |
          sum="$(gzip -dc "dacks_developer-stripe-firestore-sync-kit-$VERSION.tgz" | sha256sum)"
          actual="\${sum%% *}"
          test "$actual" = "$EXPECTED" || { echo "::error::sha256 is $actual, expected $EXPECTED"; exit 1; }

  tag-publish:
    needs: tag-build
    if: inputs.publish
    runs-on: ubuntu-latest
    timeout-minutes: 10
    environment: npm-publish
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/download-artifact@PIN
        with:
          name: tag-package
      - env:
          EXPECTED: \${{ inputs.expected_sha256 }}
          VERSION: \${{ needs.tag-build.outputs.version }}
        run: |
          sum="$(gzip -dc "dacks_developer-stripe-firestore-sync-kit-$VERSION.tgz" | sha256sum)"
          actual="\${sum%% *}"
          test "$actual" = "$EXPECTED" || { echo "::error::sha256 is $actual, expected $EXPECTED"; exit 1; }
      - env:
          DEPLOYED: \${{ inputs.deployed_run_sha256 }}
          VERSION: \${{ needs.tag-build.outputs.version }}
        run: |
          [[ "$DEPLOYED" =~ ^[0-9a-f]{64}$ ]] || { echo "::error::no deployed run is recorded as passed for this package: give the sha256 of its uncompressed tar"; exit 1; }
          actual="$(gzip -dc "dacks_developer-stripe-firestore-sync-kit-$VERSION.tgz" | sha256sum | cut -d ' ' -f 1)"
          test "$actual" = "$DEPLOYED" || { echo "::error::the uncompressed tar of this package has sha256 $actual, not $DEPLOYED, the one a deployed run passed for"; exit 1; }
      - uses: actions/setup-node@PIN
        with:
          node-version: 24
          package-manager-cache: false
      - run: npm install --global --ignore-scripts npm@11.21.3
      - env:
          VERSION: \${{ needs.tag-build.outputs.version }}
          VERBOSE: \${{ inputs.verbose && 'true' || '' }}
          DIST_TAG: \${{ inputs.dist_tag }}
        run: npm publish "./dacks_developer-stripe-firestore-sync-kit-$VERSION.tgz" --access public --provenance --tag "$DIST_TAG" \${VERBOSE:+--loglevel verbose}
      - if: inputs.dist_tag == 'latest'
        env:
          VERSION: \${{ needs.tag-build.outputs.version }}
          VERBOSE: \${{ inputs.verbose && 'true' || '' }}
        run: npm dist-tag add "@dacks_developer/stripe-firestore-sync-kit@$VERSION" next \${VERBOSE:+--loglevel verbose}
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
