# Doctor: check your setup

`npm run doctor` tells you whether a project is ready to run the kit, and what to do next if it is not. It prints one line per check and exits with code 1 when any check fails.

```sh
npm run doctor
```

Each line starts with `ok`, `FAIL` or `skip`. A `FAIL` line ends with `Next:` and one plain step.

## What it checks

| Check            | Passes when                                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `node`           | Node.js 20 or later is running.                                                                                                                                                      |
| `tools`          | The dependencies are installed (`npm ci`).                                                                                                                                           |
| `build`          | The package is built (`npm run build`): the smoke server and the quickstart load `dist/`.                                                                                            |
| `config`         | `firebase.json` and `package.json` are valid JSON and `firebase.json` names a Firestore emulator port.                                                                               |
| `java`           | A Java runtime is found for the Firestore emulator: `JAVA_HOME`, or the Homebrew `openjdk@21` folder.                                                                                |
| `api_key`        | `STRIPE_TEST_SECRET_KEY` is set and is a test-mode secret key (`sk_test_`), which the integration run needs. For a live-mode key or a restricted key it says which it saw and fails. |
| `webhook_secret` | `STRIPE_WEBHOOK_SECRET` or `SMOKE_WEBHOOK_SECRET` is set and is a signing secret.                                                                                                    |
| `firestore_host` | `FIRESTORE_EMULATOR_HOST` is not set, or it is `host:port` and the emulator answers there.                                                                                           |
| `quickstart`     | The built webhook handler answers a signed test event `200 applied` and a tampered one `400 no_match`.                                                                               |

The `quickstart` check runs the handler on `127.0.0.1` with a signing secret it makes for the check and throws away. It needs no key and no network. If the build is missing it is skipped, so one problem shows as one failure.

## Options

- `--no-integration` skips `java`, `api_key` and `firestore_host`, the checks that only the integration run needs. Use it where there is no Stripe key or emulator, for example to check the quickstart.
- `--root <folder>` checks another folder instead of the repository the script lives in.

## What it never does

It reads the names of environment variables and tests the shape of a value (a test-mode key, a signing secret), but it never prints, logs or stores a value. It does not print a path taken from a variable, or an error message that might hold one. It does not change a file. It makes no request to Stripe, so it creates and changes nothing there with a key of either mode. The kit's clients themselves accept keys of both modes.
