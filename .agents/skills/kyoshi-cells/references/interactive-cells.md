# Interactive cells and question types

## How the existing interaction works (questions)

```
QuestionView ──useNotebookActions().respond(cellId, payload)──▶ App.tsx respond()
  └─ api.ts postResponse(nbId, cellId, payload)  POST /api/notebooks/:id/cells/:cellId/response
       └─ http.ts ─▶ TurnRunner.answer(cellId, payload)          src/server/turns.ts
            1. wait out modeChange          (a mode switch owns the idle session)
            2. validate: 404 unknown / not a question, 409 already_answered, 400 type mismatch
            3. grade (gradeAnswer; written text stays ungraded)
            4. pendingAnswers++ → await save() → broadcast({type:"cell"}) → pendingAnswers--
            5. checkAnswerBatch(turnId): all questions of that turn answered?
                 → startAnswersTurn: Turn{kind:"answers"} + buildAnswersMessage → connection.prompt("[kyoshi] The learner answered…")
       ◀─ returns the updated cell → App upserts it (SSE also delivers the same cell)
```

The agent closes the loop for free answers with the `grade_response` host tool → `TurnRunner.recordFeedback` → `response.feedback` → broadcast.

## Adding an interaction to a new kind

Copy that shape; don't overload `/response` (it is question-specific).

1. **Route** in `src/server/http.ts`, next to the response route: `POST /api/notebooks/:id/cells/:cellId/<verb>` (e.g. `run`). Parse with `readJson`, reject non-objects with 400, call the runner, map `TurnError` to `errorResponse(err.code, err.status)`. Keep it under the existing Host/Origin guard (all non-GET routes are).
2. **TurnRunner method**: same order as `answer`: `while (this.modeChange) await this.modeChange.catch(() => {})`, find the cell, check `cell.kind`, validate the payload, mutate the cell, `await this.save()`, `this.broadcast({ type: "cell", cell })`, return the cell. If it must not overlap a running agent turn, throw `TurnError(409, "turn_running")` when `this.busy`; if it counts as busy work, increment a counter that `busy` checks (see `pendingAnswers`).
3. **Long work** (running code, rendering): mutate the cell progressively and call `this.dirty(cell)` (50 ms batched broadcast); persist with `this.schedulePersist()` during, `await this.save()` at the end. Give the cell a `status` field (`"idle" | "running" | "done" | "error"`) so the view can show progress after a reload.
4. **Client**: wrapper in `web/src/api.ts`; a new member on `NotebookActions` (`web/src/actions.tsx`: interface + no-op default) implemented in `App.tsx` next to `respond` (it has the notebook id and `upsertCell`); the view calls it via `useNotebookActions()`.
5. **Telling the agent** (optional): either fold the result into the next prompt, or mirror `checkAnswerBatch` → `startAnswersTurn` to start a `[kyoshi] …` turn. Keep `[kyoshi]` as the prefix for app-originated messages; the teacher prompts reference it.
6. **Tests**: drive the `TurnRunner` method directly in `turns.test.ts` (status codes + resulting cell), and one HTTP round trip in `http.test.ts` only if the route parsing has branches.

### Design notes: executable (Jupyter-like) cell

Not implemented; constraints from the current architecture:

- Execution must happen in the server (Bun) — the web app is a static bundle. Spawn per-notebook interpreter processes from `TurnRunner` (like `AcpProcess`) and stop them during notebook teardown/delete.
- Outputs (`stdout`, `stderr`, rich `display_data` such as PNG/HTML) belong in the cell (`outputs[]`); keep payloads small — the whole notebook JSON is rewritten on each save and every `cell` event resends the full cell.
- Run only on an explicit learner action (button), never automatically from agent output; the agent can *create* code cells via a host tool, the learner runs them.
- HTML outputs must render sandboxed (see `web/src/components/SourceHtml.tsx` for the opaque sandbox pattern), never via `dangerouslySetInnerHTML`.
- `toMarkdown` should export source as a fenced block plus text outputs, so `<id>.md` stays readable in Obsidian.

## New question type (extends the `question` kind)

The answer payload is one exported type, `QuestionAnswer` (`InputAnswer` per input), in `src/shared/cells/question.ts`, used by `TurnRunner.answer`, `api.ts postResponse`, `actions.tsx` and `App.tsx`. An auto-graded input joins `AutoItem` and `AutoResponse`, and so works standalone and as a `parts` part with no extra wiring.

1. `src/shared/cells/question.ts`: add the question shape to `AutoItem` (or `Question`), its payload to `InputAnswer`, its graded form to `AutoResponse`; extend `autoVerdict` if it can be partly right, `repairQuestionText`, `keyLines` (export), `givenText` (answer summary), and `mcqItems` if it is a pick the blind verifier must check.
2. `src/shared/grading/index.ts`: `QuestionArgs`, a `readItem` branch (problems list + build the item; watch for fields that don't get copied), and a `gradeInput` branch that returns `undefined` for a payload of the wrong shape.
3. Agent contract: `ITEM_PROPERTIES` and the type enums in `src/server/tools.ts` (exposed through MCP for every configured ACP agent). Describe the type, and when to choose it, in both teacher prompts.
4. `describeAnswer` in `src/server/turns.ts`: the summary line(s) the agent receives.
5. `web/src/cells/question/QuestionView.tsx`: an input component dispatched from `ItemInput`, plus `typeLabel`, `emptyAnswer` and `blankNote` branches; styles in `question.css`.
6. Tests: `grading.test.ts` (validation + grading boundaries); `turns.test.ts` (answer → response + answers-turn message, verifier payload for picks); `store.test.ts` export sample.
