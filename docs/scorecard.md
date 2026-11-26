# Repository scorecard

One number per dimension of the repository's health, and a list that ranks the dimensions furthest from their target, so that the weakest place is easy to see. It only reads: it never writes a file, and it is not part of `npm run ci`.

```sh
npm run test:coverage   # writes the test and coverage results that the scorecard reads
npm run scorecard       # prints the scorecard
node scripts/scorecard.mjs --offline   # does not start the audit or GitHub (shown as unknown)
```

## The dimensions

| Dimension                | Read from                                                         | Target            | Gap is                                       |
| ------------------------ | ----------------------------------------------------------------- | ----------------- | -------------------------------------------- |
| Tests                    | `coverage/junit.xml`, written by `npm run test:coverage`          | 0 failing tests   | the failures out of 10                       |
| Coverage                 | `coverage/coverage-summary.json`, the lowest of the four measures | 90 percent        | the shortfall as a fraction of the target    |
| Commit standards         | `node scripts/standards-check.mjs commits origin/main..HEAD`      | 0 violations      | the violations out of 10                     |
| Repository hygiene       | `node scripts/standards-check.mjs hygiene .`                      | 0 violations      | the violations out of 10                     |
| Licence check            | `node scripts/check-licences.mjs`                                 | 0 failures        | the failures out of 5                        |
| Dependency audit         | `npm run audit -- --omit=dev` (what the package ships)            | 0 vulnerabilities | the vulnerabilities out of 5                 |
| Oldest open issue        | `gh issue list`                                                   | 30 days or fewer  | the days over the target as a fraction of it |
| Oldest open pull request | `gh pr list`                                                      | 7 days or fewer   | the days over the target as a fraction of it |

The gap runs from 0 (the target is met) to 1 (the worst). The score is the distance from the worst, out of 100: a dimension that meets its target scores 100. The improvement list holds the dimensions that are short of their target, furthest first; a tie keeps the order of the table. A dimension that meets its target is not listed.

## Unknown is not zero

A sensor that cannot read its source gives the dimension `unknown`, with the reason: a missing file (run the tests with coverage first), a check that printed no count (is `origin/main` fetched, is `npm ci` done?), a command that could not start, no network for the audit, or `gh` not signed in. An unknown dimension is not scored and not ranked, and the scorecard lists what could not be read beneath the improvement list. A reading that is not a number of at least 0 is treated the same way.

## Limits

The targets and the caps are choices written in `scripts/scorecard.mjs`, not facts about the repository; change them there. The gap of a count is capped, so ten or more failing tests are as bad as one hundred. `gh` is asked for the 500 newest open issues and pull requests. If the list comes back full, the oldest open item may be beyond it, so that dimension is shown as unknown with that reason instead of the age of the oldest item that was listed. The pull request ages and the commit check depend on `gh` and on `origin/main`, so a run without them shows those as unknown.
