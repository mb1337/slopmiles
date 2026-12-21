# Evals

An eval runs a real coach model against SlopMiles' real prompts and tools and scores what it does.
Use one where a unit test cannot help: model output changes from run to run, and a small change to
the coach's instructions can move it.

Run an eval when a change affects what the coach sees or does: the weekly review or chat prompts,
`server/workspaceTools/*.mjs`, the coach skills, the output schemas in `data/`, or the context files
the workspace writes.

| Eval                              | Measures                                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------------------ |
| [weekly-review](weekly-review/)   | Whether the weekly plan follows the athlete's run days, long-run day, injuries, races, volume and equipment, and whether outdated notes are cleaned up. |

## Run an eval

```bash
npm run eval:weekly-review -- --out evals/runs/before --provider claude --model claude-haiku-5-5 --case steady-build
```

- It uses your local coach CLI login, like the server does, and a database of its own under
  `--out`, so it never touches `data/slopmiles.db`.
- `--provider codex|claude|agy|pi` (default `codex`), `--model`, `--effort` (reasoning effort, or
  pi's thinking level).
- `--case <id>` limits the run; repeat it for several. `--samples <n>` runs each case n times.
- `--baseline evals/runs/before/results.json` adds the earlier pass counts to the summary.
- A run writes `results.json` (every plan and check) and `summary.md`. `evals/runs/` is gitignored.

Start with one case and one sample to check the setup. A weekly review is a full coach run: about a
minute and a few cents on a small model, several minutes on a large one.

`npm test` runs the graders' unit tests (`*/grade.test.ts`). It never calls a model.

## The shape of an eval

- `evals/<eval>/run.ts` is the entry point, with an `eval:<eval>` script in `package.json`.
- Cases are data in `cases.ts`. Each has an `id`, a `source` (the commit, issue or report it guards)
  and its checks.
- The eval imports the code under test from source: it calls the same function the server does.
  Never copy prompts, tool text or schemas into an eval, so it always tests the current text.
- Grading is plain logic in `grade.ts`, tested in `grade.test.ts`.

## Rules for cases

- A case reproduces a real bad plan, or guards a real good behavior. Name its source.
- When fixing a coach behavior, add the case first. It must fail on the old prompt and pass on the
  new one.
- Keep controls (`control: true`): cases where the right plan is ordinary. They catch a fix that
  overcorrects.
- Model output varies. Run each case several times (`--samples 3`) before trusting a change. A case
  fails when half or more of its samples fail. Compare against a baseline on the same model, not an
  absolute score.
- No real athlete data in cases: made-up names, places and runs.

## Cost

Run only the cases your change touches until they pass, then one full run on the model you coach
with before merging.
