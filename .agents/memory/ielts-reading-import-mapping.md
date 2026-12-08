---
name: IELTS Reading import mapping
description: Map common IELTS Reading formats to answer controls and validate numbered answer-slot ranges.
---

For IELTS Reading, prefer `single_choice`, `multiple_choice`, `fill_blank`, and `matching`; do not use essay for reading questions. A numbered item that selects a letter from a shared answer bank is an independent single-choice dropdown, not a one-to-one matching record. Reserve `matching` for actual fixed pairs between two columns. Keep continuous summary text in one grouped fill-blank question, keep separate statements as separate questions, and do not repeat shared stems. Validate the number of generated answer slots against each `Questions N–M` range. When one card contains multiple answer slots, show every printed question number beside its own input and show the full range on the card.

**Why:** The user wants the common IELTS question formats recognized consistently, with correct numbering and no repeated content that forces repeated edits.

**How to apply:** When adjusting IELTS PDF import prompts or rendering, preserve one answer slot per printed number. Count each fill-blank placeholder and each true matching pair as an answer slot; never let a group card's first badge stand in for the labels on all its inputs.
