---
name: IELTS Listening import mapping
description: Keep Listening recognition separate from Reading and validate its four-part, forty-question structure.
---

Treat Listening as its own import workflow, not as a Reading passage variant. A complete IELTS Listening paper normally has four Parts and answer slots 1–40, usually ten per Part; compare against this pattern and warn on partial or mismatched material instead of rejecting it. Derive response semantics from printed instructions: one-choice questions use single-select, Choose TWO/THREE uses one multi-select question with all printed answer-slot numbers, and free-response completion uses text entry. A shared printed answer bank makes single-select a dropdown; per-question alternatives use radio controls. For map/plan/diagram labels, use text entry only when learners write labels; use selection controls when the paper supplies a bank. If an answer key is included, map its explicit answers to the corresponding questions; never create questions from the key or guess absent answers. Keep prompts, section boundaries, answer keys, and optional audio separate.

**Why:** The user wants Listening recognition to have its own strict rules because a Listening paper has four sections, different question groups, and often a printed answer key; only the response mechanics are shared with Reading.

**How to apply:** Use a Listening-specific prompt and deterministic classification of source ranges before AI normalization. Validate per-Part and total numbered coverage, answer-bank sizes, and choose-two/three slot metadata. Show mismatches as warnings and let the user confirm saving; keep hard validation for structurally missing required data.
