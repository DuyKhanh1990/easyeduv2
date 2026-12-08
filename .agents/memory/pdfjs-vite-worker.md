---
name: PDF.js worker in Vite
description: Avoid PDF.js fake-worker loading failures in the Replit Vite preview.
---

In the Replit Vite app, importing the PDF.js worker with `?url` and setting `GlobalWorkerOptions.workerSrc` can fail when PDF.js falls back to its dynamically imported fake worker. Bundle the worker with Vite's `?worker` import and assign a `Worker` instance to `GlobalWorkerOptions.workerPort`.

**Why:** The IELTS PDF import preview showed “Setting up fake worker failed” while trying to dynamically fetch the worker module. Vite successfully built the worker as a separate asset with the `?worker` pattern.

**How to apply:** For browser-side PDF.js page rendering in this project, prefer Vite's `?worker` import and `workerPort`; confirm rendering in the authenticated flow when the app database is available.
