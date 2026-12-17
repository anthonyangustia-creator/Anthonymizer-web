# Anthonymizer Web

Browser-only version of Anthonymizer, an on-device document anonymizer for Word (.docx) and PDF files.

Everything runs in the browser. Documents are never uploaded, and there is no backend. The site is static files only.

## Offline and installing

The built site registers a small service worker (`sw.js`, generated at build time) that keeps the app files on the device, so the app opens and works without a connection after the first visit. The model keeps its own cache. A new version waits until the user taps "Reload to update". `tools/offline_check.mjs` and `tools/update_check.mjs` test both in real Chrome.

## Status

Baseline. This commit (tag `baseline`) is an empty skeleton so later work can be compared against a fixed starting point. No detection code yet.

## Relationship to the desktop app

The Windows desktop app (Python, PySide6, version 1.0) lives in the private repo `Anthonymizer`. It stays the reference engine and benchmark. This repo ports its behaviour to TypeScript:

| Desktop (reference) | Web (this repo) |
|---|---|
| `src/detect.py` rules and scoring | `src/detect/` |
| spaCy `en_core_web_md` | `src/ner/` (small in-browser NER model) |
| `src/redact.py` writer and leak check | `src/redact/` |
| `src/docxparts.py`, `src/pdfparts.py` | `src/io/` |
| `tools/benchmark.py`, `tools/make_corpus.py` | `tools/` |

Desktop baseline to compare against (120-document corpus): 78.7% automatic, 11.5% would ask, 4.6% partial, 5.1% missed.

## Rules carried over from the desktop app

- Fail closed: read the saved file back, and save nothing if any approved text can still be found.
- English only; .docx and PDF; one file at a time.
- Review modes: Guided, Semi-automatic (Cautious / Balanced / Fast), Fully automatic, each with a final preview.
- Tags: `[NAME_1]` for people, `[COMPANY_1]` for organizations, `[IMAGE_n]` for pictures. File names use the same tags without brackets.
- No realistic fake values. No upload of documents, ever.

## Layout

```
src/detect/   rule layer (regex recognizers, scoring, word lists)
src/ner/      in-browser NER model loading and mapping to entity types
src/redact/   matching, replacement, read-back leak check
src/io/       .docx and PDF reading and writing
tools/        corpus generation and benchmark runner
tests/        unit and regression tests
docs/         porting notes and decisions
```

## Hosting

Static files only. Prototype on GitHub Pages; release on Cloudflare Pages with the model file on R2. Serve with a strict Content-Security-Policy so the page cannot send data to other addresses.

## Running the app

```
npm install
python3 tools/export_spacy.py <folder>     # once: writes the model files (needs spaCy + en_core_web_md)
cp <folder>/* public/models/               # served at /models/ (the files are committed, about 25 MB)
npm run dev                                # http://localhost:5173
npm run build && npm run preview           # the built page, with its Content-Security-Policy
npm run browser-test -- file.docx file.pdf # drives the built page in Chrome and lists any request that leaves the server
```

For a hosted copy, put the five model files on a static host and build with `VITE_MODEL_BASE=https://models.example.org/models/`
(the Content-Security-Policy then allows that one address). The model files are fetched once and kept in the browser's cache.
Everything that touches a document runs in a Web Worker (`src/app/engine.worker.ts`); MuPDF (10 MB of WebAssembly) is loaded only when a PDF is saved.

## Licence

Copyright (C) 2026 The Anthonymizer authors.

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the file `LICENSE` for the full text.

If you run a modified copy of this program as a service that others use over a network, the AGPL requires you to offer them the complete source code of your version. The PDF engine (mupdf) is AGPL-3.0 as well; other components and the model are listed in `THIRD_PARTY_NOTICES.md`.

The tool helps find and hide sensitive details but can miss some. Always check the result before sharing a document.
