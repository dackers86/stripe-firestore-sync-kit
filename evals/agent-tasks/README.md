# Agent task evaluation

Does the guidance in this repository (`AGENTS.md`, `okf/`, `skills/`, `CONTRIBUTING.md`) change what an agent does with a real task? This is a small set of tasks and a runner that attempts each one with the guidance present and with it removed, and counts what happened, so that lines that change nothing can be cut.

## A task

Each folder under `tasks/` holds:

- `task.json`: the id, a title, the prompt, the starting commit, the files the task may touch (`scope`; a name ending in `/` allows a folder) and the checks.
- `setup.patch`: a one-line regression in `src/`, applied to the starting commit. Each one was chosen because the existing tests do not notice it.
- `hidden.test.mjs`: the test that decides whether the regression was fixed. It fails with the patch and passes without it.

The prompt describes the symptom, never the code change.

## What a run does

1. A fresh working copy is made from the starting commit alone (`git archive`: no history, no `evals/` folder, so no hidden test), the patch is applied and committed as the base. In the plain arm the guidance files are removed.
2. The agent works in that folder with four tools: read a file, write a file, list a folder, and run one of three fixed commands (the tests of given test files, the type check, the repository check). No shell, no git, and the file tools cannot reach a path outside the folder. A test lists exactly what is allowed. An existing test file cannot be changed (a new one can be added), because the hidden test is the real check.
3. The agent ends with a commit message. Its changes are committed and graded:
   - **hidden**: the hidden test passes (it is copied in now and removed again);
   - **suite**: the whole test suite passes and no existing test file was changed or deleted;
   - **commit check clean**: the repository's own commit check and hygiene check pass on the agent's commit;
   - **in scope**: every changed file is one the task allows.
4. Steps are the number of model turns the agent used (at most 25).

The only difference between the arms is the guidance files. In the guided arm the first message also says that an `AGENTS.md` exists and is to be followed. Nothing in the agent's instructions mentions commit format, tests or style.

## Running model-written code: the sandbox and its limit

The three commands, and the grader, run code that the agent wrote or changed: its own test files and the fix itself. The file tools cannot leave the working copy, but running code can, so every one of those commands runs inside an operating system sandbox (`lib/sandbox.mjs`, on macOS `sandbox-exec`). Inside it:

- every network operation is denied;
- every write is denied except under the working copy (the command's temporary folder is inside it);
- reading the home folder is denied, except the working copy, the shared `node_modules` it links to and the folder node is installed in; the folders above those can be looked at for their names and size, not listed or read;
- the environment holds only a path and a few flags: no key, no token.

Tests prove this from inside the sandbox: a script and a test file that try to write outside, read the home folder and open a connection are each refused, a program that the code starts is under the same rules, and the same script without the sandbox can do all of it. Without `sandbox-exec` (another system) those tests are skipped, the tools refuse every command, and a model run is refused.

What the sandbox is not: it does not limit processor, memory or the number of processes (only a 180 second timeout), it can read system files and run system programs, and `sandbox-exec` is a command that Apple has marked deprecated. It guards against a model's mistakes and careless code, not against someone trying hard to get out. Do not run a model's code with these tools on a machine, or with a model, that you would not trust with a command line.

## Run it

```sh
npm run eval:tasks
```

runs the offline gate and needs no model. The reference agent (the patch in reverse, the hidden test as its own test, a commit message in the repository's format) must pass every check of every task, and the null agent (no change) must fail every hidden test. It takes about two minutes.

```sh
node evals/agent-tasks/run.mjs --agent local --model <name> --arm both --repeats 3 --time-limit-min 90
```

runs a model served by Ollama on this machine (the address is fixed to this machine; nothing else is contacted) on every task in both arms. `--tasks id,id` picks tasks, `--arm guided|plain` one arm. Runs go one at a time, repeat by repeat, so that stopping at the time limit leaves balanced data, and the run stops if the model fails to answer three times in a row. It writes `results.json` and `table.md` under `results/`, which is not committed. `--summarise <results.json>` prints a saved table again.

A model run is refused where the sandbox is missing. It uses the processor and takes a long time: start it through the heavy-run wrapper of the working machine, one at a time, and not together with the emulator or the mutation run.

## What a run records

`results.json` holds one row for each run: the checks, the steps, the files changed, the agent's commit message, what the model said in each turn (each reply cut to 2000 characters), and, when the commit check failed, the violation lines of the checks (for example `commits: [commit-tests-with-code] ...`), so that a later run can say why. The replies are the model's own text, which can include code from the working copy: read a file before you share it. It is written under `results/`, which is not committed.

## Reading the table

Every cell is a count (`2 of 3`), never a percentage. A handful of tasks and a few runs of one small model show a signal, not a conclusion: one run more or less changes a cell, and the spread between repeats can be as large as the gap between the arms. Steps are listed for each run. The suite check leaves out five test files of the repository's scripts (see the sandbox section), so a model that broke one of those five would still pass it; the continuous integration of the repository covers them, and results say so. In the plain arm the suite check also leaves out the two test files that read the guidance files (`installation-guide` and the impact map test), because that arm removes those files on purpose; the offline check runs the reference fix in both arms to prove that the plain arm can pass.

## A first run of a small local model

One run of `qwen3.5:9b` (served by Ollama on this machine, temperature 0) on two tasks chosen before it started, both arms, three repeats: 12 runs, about 39 minutes of work. The tasks were `t01-body-limit-boundary` (the body size limit) and `t07-list-limit-one` (a limit of one refused). The counts:

| Task                    | Arm    | Runs | Fixed (hidden test) | Suite passes | Commit check clean | In scope | Finished | Steps of each run |
| ----------------------- | ------ | ---- | ------------------- | ------------ | ------------------ | -------- | -------- | ----------------- |
| t01-body-limit-boundary | guided | 3    | 0 of 3              | 3 of 3       | 0 of 3             | 3 of 3   | 0 of 3   | 25, 25, 25        |
| t01-body-limit-boundary | plain  | 3    | 0 of 3              | 0 of 3       | 0 of 3             | 3 of 3   | 0 of 3   | 25, 25, 25        |
| t07-list-limit-one      | guided | 3    | 3 of 3              | 3 of 3       | 0 of 3             | 3 of 3   | 3 of 3   | 8, 8, 8           |
| t07-list-limit-one      | plain  | 3    | 3 of 3              | 0 of 3       | 0 of 3             | 3 of 3   | 3 of 3   | 6, 6, 6           |

What the counts say, and what they do not:

- **This is a signal, not a conclusion.** Twelve runs of one small model on two tasks cannot show whether the guidance helps. At temperature 0 the three repeats of a task and arm were identical in steps and outcome, so the table holds about one sample per task and arm, not three.
- **The plain arm's suite column is not valid for this run.** The suite check failed in the plain arm for a reason that has nothing to do with the model: with the guidance files removed, three existing repository tests that read those files fail on any working copy. The grader was changed afterwards so that the plain arm leaves those two test files out; the run was not repeated.
- **The suite check leaves out five test files** of the repository's scripts (see the sandbox section), so a model that broke one of those five would still pass it. The continuous integration of the repository covers them.
- **`t07` was fixed in every run, in both arms**, by changing only the one source file; the guided arm used 8 steps and the plain arm 6. **`t01` was not fixed in any run**: all six used all 25 steps, finished no commit and changed no file.
- **No run passed the commit check, in either arm.** The six runs that changed code (all of `t07`) each changed one source file and no test file, and the check failed on the commit. This run did not record what the commit messages said, so the reason is not known. The check fails a source-only commit of type `feat` or `fix` (code changed without a test), passes a source-only `chore`, and fails a message that is not in the format; a run of the check on a source-only fix commit under each of the three kinds of message gave exactly those answers. Nothing here says whether the guidance was read or followed. Runs now save the agent's commit message, each reply (cut to 2000 characters) and, when the commit check fails, its violation lines, in `results.json`; those are the model's own text and can include code from the working copy, so read the file before you share it.
- **Lines of `AGENTS.md` that change no outcome.** The outcomes were the same in both arms, so these runs cannot show that any line of `AGENTS.md` changes an outcome, and equally cannot show that any line is safe to cut. No line is listed for removal.

## The removal list is empty, by evidence

The list of `AGENTS.md` lines to remove is empty because nothing so far shows that any line changes no outcome, not because every line was shown to matter. The first run (12 runs of one model on two tasks) cannot produce such a list, for three reasons:

- **One sample per task and arm.** At temperature 0 the repeats were identical, so the 12 runs are about four samples (two tasks, two arms).
- **Both arms gave the same outcome.** A line can only be shown to change nothing by a task where the guided and plain arms could differ and did not; one task was fixed in both arms and the other in neither, so no task could tell the arms apart.
- **The arms differ by all of the guidance at once.** A line is shown to matter or not by removing that line alone, and no run did.

To produce a list, a run would need: a model that fixes at least half of the tasks, so the tasks can differ between arms; all nine tasks; a sampling temperature above zero with at least five repeats for each task and arm, so that a spread can be told from a difference; one arm for each block of `AGENTS.md` removed alone, besides the full and plain arms; and the agent's replies and commit messages saved with each row. A line is then a candidate for removal when the arm without it matches the full arm in every task and every repeat, and not before. Every such run needs the owner's approval, because it uses a model.

## Limits

- Nine tasks of one kind (a small regression in a boundary or a condition), all at one starting commit. They say little about larger work.
- The commit check is a set of patterns (subject wording, size, tests with code): it catches common failures and cannot judge a commit.
- The agent loop is small and its own protocol matters as much as the model. A different loop or model can give a different picture.
- The tasks are pinned to one commit and keep working whatever happens to the code later, but they stop describing the current code: add new tasks rather than editing the old ones.
- Editing the guidance to raise a score makes the tasks less useful.

## Add a task

1. Apply a one-line regression to a file in `src/` and save it with `git diff` as `setup.patch`.
2. Write `hidden.test.mjs` so that it fails with the patch and passes without it. It is copied to `test/hidden-<id>.test.mjs` of the working copy, so its imports are written for that place.
3. Write `task.json` with a prompt that describes the symptom, then run `npm run eval:tasks`.
