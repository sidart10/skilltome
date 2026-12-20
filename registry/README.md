# Registry

Pointer-first catalog entries live here, organized by component type (`skills/`, `plugins/`, `mcps/`, `agents/`).

- Store **manifests only** (never copy third-party skill source code into this directory).
- Every manifest must validate cleanly with `@forma/schema` and pass the Stage 1 + Stage 2 inspection gate before listing.
