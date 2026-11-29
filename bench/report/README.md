# Benchmark report

The shared report page is built from the three CSV files here, which are taken from each benchmark's `results.json`:

- `edits_runs.csv`: `bench/edits`, one row per run.
- `memory_sessions.csv`: `bench/memory`, one row per session.
- `ui_flows.csv`: `bench/ui`, one row per flow.

`page.html` is the report page's source. Method, raw data and limits are in each benchmark's own `README.md`.
