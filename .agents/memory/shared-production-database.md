---
name: Shared production and workspace database
description: Production and the Replit workspace share data, even when they run different code versions.
---

The user identifies workspace `DATABASE_URL` as the EasyEdu v2 production database used for testing.

**Why:** The user clarified that this production environment is being used for testing and connected it for authorized schema work.

**How to apply:** Use `DATABASE_URL` only for explicitly authorized test work on EasyEdu v2. Do not assume it covers other customer databases such as Mona; confirm separately before changing those.
