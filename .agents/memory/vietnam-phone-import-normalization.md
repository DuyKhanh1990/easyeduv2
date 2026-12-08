---
name: Vietnamese phone numbers in student imports
description: Business assumptions for normalizing phone numbers from student Excel files.
---

Student Excel imports are primarily Vietnamese phone numbers. Preserve an existing leading `0`; normalize a valid `+84` number to the domestic `0` prefix; assume an unprefixed 9-digit number is Vietnamese and add `0`. Do not blindly prefix other lengths or numbers with another country code.

**Why:** The user said imported numbers are usually Vietnamese and approved automatic handling for `+84` and 9-digit inputs, while avoiding silent changes to unrelated international numbers.

**How to apply:** When changing student Excel import or templates, preserve phone numbers as text where possible, use explicit Excel zero masks when recovering numeric cells, and keep ambiguous formats unchanged or flagged.
