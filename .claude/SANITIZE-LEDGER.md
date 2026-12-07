# SANITIZE-LEDGER.md

The book every sanitization change is written in. The sanitizer stages write it, the
**sanitizer-skeptic** checks it, the coordinator reverts from it. **A change that is not in
the ledger is a bug**: nobody checked it, and nobody can take it back.

## Units
A **unit** is the smallest change that is kept or reverted as a whole: one rule applied in
one place, with every edit it needs. Moving a const out of a component is ONE unit: the
deletion in the component, the import, and the addition to `const/`.

Each stage writes one ledger per slice, `units/<slice><stage>.json` (stage `1` norms,
`2` relevance, `3` reducer), and updates it as it goes, not at the end:

```json
{
  "slice": "A",
  "stage": "norms",
  "units": [
    {
      "id": "A1-03",
      "round": 0,
      "rule": "CONVENTIONS B · What goes where — user-facing copy lives in the constants file",
      "problem": "inline JSX copy 'Save draft' at DraftBar.tsx:41",
      "edits": [
        { "file": "src/features/x/components/DraftBar.tsx", "old": "…", "new": "…" },
        { "file": "src/features/x/const/xConstants.ts", "old": null, "new": "…whole file…" }
      ],
      "depends_on": [],
      "fixes": null,
      "refs_checked": ["DraftBar.test.tsx:18 getByText('Save draft') — value unchanged"],
      "neutral": "string moved verbatim; same render output",
      "status": "live"
    }
  ],
  "not_fixed": [{ "where": "file:line", "issue": "…", "why": "the fix would change the DOM" }],
  "handoffs": [{ "file": "src/const/globalConst/…", "owner": "B", "change": "…" }],
  "withdraw": []
}
```

## Field rules
- **`id`** — `<slice><stage>-<nn>`, never reused. **`round`** — `0` for the first pass; `n`
  for rework after check round `n`.
- **`edits`** — in the order applied. `old`/`new` are exactly the `old_string`/`new_string`
  you passed to `Edit`. `new` must be non-empty and unique in its file when you write it:
  when you delete, keep an unchanged anchor line in both. A created file is `old: null`,
  `new`: its full content. Never delete a file (no shell): report it in `not_fixed`.
- **`depends_on`** — every unit whose `new` text your `old` text overlaps (you edited what
  it wrote). Read your slice's earlier ledgers to know.
- **`fixes`** — rework only: the unit this one repairs. Never rewrite an existing unit's
  edits; add a fix unit instead.
- **`refs_checked`** — every reference you grepped for what the unit touches (src, tests,
  stories, e2e, mocks, barrel re-exports), with what you concluded.
- **`neutral`** — one line: why behavior, UI and a11y are identical. If you can't write it
  truthfully, don't make the change: log it in `not_fixed`.
- **`status`** — `live`, or `reverted` (set by the coordinator, with `"reverted_because"`).
- **`not_fixed`** — real issues whose only fix changes behavior, the DOM, copy, a11y, an
  exported API, or a file outside your writable set. The user decides those.
- **`handoffs`** — a fix that needs a file another slice owns.
- **`withdraw`** — rework only: ids you want reverted rather than fixed.

## Order
Within a slice, units apply in order of (`round`, stage, list position). Slices never share
a file, so their relative order doesn't matter.

## Revert (coordinator only)
1. **Closure** — the units to revert, plus every live unit that `depends_on` or `fixes` one
   of them, transitively.
2. **Undo in reverse order** — each edit, last first: `Edit(file, old_string=new,
   new_string=old)`. `old: null` → delete the file (batch all deletes into one Bash call).
3. **Drift** — if an undo can't find its `new` text, restore every file the closure touches
   from `snapshot/` (delete a file a sanitizer created), and add every live unit with an
   edit in those files to the closure.
4. **Book it** — set each unit's `"status": "reverted"` and `"reverted_because"`.

**Restore + re-apply** (for an `UNRECORDED` hunk): restore that file from `snapshot/`, then
re-apply, in order, the edits that live units made to that file (`Edit(old → new)`). A unit
whose edit no longer applies is reverted with its closure.
