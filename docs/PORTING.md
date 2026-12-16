# Porting notes: rule layer (16 Dec 2026)

Reference: desktop repo `Anthonymizer`, commit 9433f85 (`src/detect.py`).

## What is ported
`src/detect/` holds the whole rule layer: regex translator (`py.ts`), the Presidio recognizers the desktop app
relies on (`recognizers.ts`: email, URL, phone, SSN, card, IBAN) plus its own (case numbers, street addresses),
label rules (`labels.ts`: "Address:", ID labels, tax numbers, company suffixes, party phrases, block addresses)
and scoring, header-name rule, spreading, defined-term aliases (`analyze.ts`).
Dates are found by a rule here (the desktop gets them from spaCy): full formats and month + year only.

## Check against the desktop engine (same corpus, 120 documents, 1,196 items, en_core_web_md)

| | Auto | Asked | Partial | Missed |
|---|---|---|---|---|
| Desktop Python, run here | 78.6% | 11.5% | 4.6% | 5.2% |
| TypeScript rules + the desktop's spaCy spans | 78.8% | 11.5% | 4.6% | 5.1% |
| TypeScript rules only (no NER) | 48.3% | 0.4% | 0.7% | 50.6% |

Per type the first two agree exactly (for example PERSON 386/59/5/39, ORG 81/79/53/21, EMAIL 132/132,
ADDRESS 139/140). So the port is faithful, and the remaining work is replacing spaCy with a browser model.
Rules only: structured items (email, phone, address, ID, card, IBAN, URL, case numbers, DOB) are already done;
the 50% missing is people and organizations, which need the NER model.

A tiny model-free option, `compromise` (about 300 KB, word list and grammar rules): 70.5% auto, 5.0% asked,
6.7% partial, 17.8% missed. It misses 117 of 489 names (spaCy medium misses 39) and 95 of 234 organizations (spaCy: 21).
Useful as a fallback and as a size reference, not enough alone.

Reproduce:
```
python tools/make_corpus.py corpus                       # in the desktop repo
npx tsx tools/benchmark.ts corpus                        # rules only
npx tsx tools/benchmark.ts corpus --ner spans.json       # with NER spans per document
```

## Differences found while porting
- Phone numbers: libphonenumber-js has newer metadata than the desktop's Python library. It accepts "(2005 - 2007"
  as an Israeli number and "7213.00" as a number, so phone matches need 7+ digits and must not look like a year range.
- Desktop bug (not fixed there, read-only): `COMPANY_WORDS_OK` is used in `detect.py` line 404 but never defined, so a
  capitalised single word that the model tags as organization/place and that also appears in lowercase raises a NameError.
  Defined here as an empty set.
- Regex: Python's `\w` and `\b` are Unicode-aware; the translator rewrites them. `(?i:...)` and `(?-i:...)` groups are
  rewritten into plain character classes. A pattern wrapped in `(?-i:...)` must NOT also get the JS `i` flag.

## Next
1. A browser NER model (needs a model host the sandbox can reach, see project notes).
2. File readers and the writer with the fail-closed read-back check.
3. Word to PDF output approach.

## spaCy `en_core_web_md` NER in TypeScript (same model as the Windows app)

HuggingFace is not reachable from the build sandbox and a different model would likely do worse on organisations, so the
browser version re-implements spaCy's NER instead of swapping models. `tools/export_spacy.py` writes the weights, static
vectors, hash tables and tokenizer rules; `src/ner/spacy/` runs them (no Python, no ONNX).

| Piece | File | Check against spaCy 3.8 |
|---|---|---|
| MurmurHash64A, thinc embedding hashes | `hash.ts` | exact |
| Tokenizer incl. special-case matcher, NORM/PREFIX/SUFFIX/SHAPE | `tokenizer.ts` | tokens and attributes identical on all 120 documents |
| tok2vec (4 hash tables + static vectors, 4 residual window-CNN blocks) and greedy BILUO decoder | `model.ts` | 2,109 of 2,133 entities identical (98.9%) |

Details that cost time: spaCy's string store gives words like `X`, `mark`, `PERSON` small fixed symbol ids instead of
hashes, so `strId` has to look them up first (`symbols` in `tokenizer.json`); special-case rules such as `'s` are applied
after chunk tokenisation by a phrase matcher, not only inside the affix loop.

Corpus benchmark, rules + NER:

| NER | auto | asked | partial | missed |
|---|---|---|---|---|
| desktop (full spaCy pipeline, with parser) | 78.8% | 11.5% | 4.6% | 5.1% |
| spaCy NER-only (no parser) | 78.5% | 11.6% | 4.5% | 5.4% |
| **TypeScript re-implementation** | **78.5%** | 11.4% | 4.6% | 5.5% |
| compromise (no model, 300 KB) | 70.5% | 5.0% | 6.7% | 17.8% |

Speed: about 0.1 s per document in Node. The 24 differing entities sit around whitespace tokens (an entity running
through a newline) and long digit strings; not chased further because the benchmark does not move.

Not yet done: model hosting (about 38 MB; float16 vectors would roughly halve the 24 MB table), browser loading and
caching, running the network off the main thread.

## File layer

| Piece | File | Status |
|---|---|---|
| Word reader (headers, body, footers, notes, text boxes read once) | `src/files/docx.ts` | same order and joining as desktop `_docx_text` |
| Word writer (replace across runs, strip tracked changes, comments, link addresses, alt text, risky fields, file properties, unreachable parts) | `src/files/docx.ts` | tested on the desktop `leaky_docx.py` fixture; output opens in python-docx and LibreOffice |
| Read-back check (every XML part, paragraph strings, text nodes, attribute values, embedded files) | `src/redact/verify.ts` | `anonymizeDocxFile` returns nothing unless the saved bytes pass |
| Placeholders, variant linking, whole-word matching, output file names | `src/redact/mapping.ts` | straight port of the desktop mapping half |
| Text PDF reader (pdf.js, lines rebuilt into paragraphs) | `src/files/pdf.ts` | identical to PyMuPDF text on the desktop fixture and 4 of 6 LibreOffice-made PDFs; the other two differ only by runs of spaces collapsing to one |

| PDF writer (MuPDF via mupdf.js, the engine PyMuPDF wraps): prepare, find whole words, redact, grey labelled boxes, second pass, scrub | `src/files/pdfwrite.ts` | corpus PDFs and a deliberately leaky PDF (hidden text, text outside the page, comment, link, properties, attachment, bookmark) all pass the check |
| PDF read-back check (page text without clipping, annotations, links, properties, attachments, every string in every object) | `src/redact/verifypdf.ts` | `anonymizePdfFile` returns nothing unless it passes |

**Output format = input format** (decided 2026-12-16): Word in, Word out; PDF in, PDF out (`anonymizeFile` picks the writer).

Learned the hard way: MuPDF's `clean` save option takes about two minutes per file in WebAssembly and, combined with
`garbage=deduplicate`, produced a PDF with missing fonts. The writer saves with `garbage=deduplicate,compress` (read-back
confirms the old unredacted content is gone). A regex escape of `-` is invalid in a Unicode-mode JS regex outside a
character class, which broke every document with a hyphenated name until the PDF end-to-end run found it
(`tests/mapping.test.ts` now covers it).

Licence: mupdf.js is AGPL-3.0, like PyMuPDF in the desktop app. A hosted version must offer its source to its users.

Not yet ported: picture replacement ([IMAGE_n]) in Word and PDF, the layer-name and some catalogue cleanup details of
`_clean_pdf_names`, and the review UI.

## Browser app (first working version)

`index.html`, `src/app/` (page, worker, model loader), `vite.config.ts` (adds a strict Content-Security-Policy to the build:
the page may only talk to its own address and the model host). Tested in real Chrome with `tools/browser_test.mjs`: model loads
and is cached, a .docx and a PDF go through upload, review, anonymize, download; no request leaves the local server and
there are no console errors. The saved files also pass the desktop app's own `find_leaks`.

Found on the way: importing MuPDF at the top of the worker kept it from ever answering (10 MB WebAssembly compile in a worker
before the message handler exists), so MuPDF and pdf.js load on demand. An inline `style=` attribute is refused by the policy
(`style-src 'self'`), so the page uses classes only.

Review screen so far: one list, "Will be hidden" (certain, ticked) and "Please check these" (uncertain, unticked), plus "Add your own".
Not built yet: the Guided / Semi-automatic (Cautious, Balanced, Fast) / Fully automatic modes with the final preview, per-type
tag wording, the mapping file download, pictures, batches, installable/offline use.

## Review modes (browser app)

`src/app/review.ts` ports the desktop semantics: findings are grouped by (type, lower-cased text); a group's score is its lowest finding score; caution thresholds Cautious 0.99 / Balanced 0.8 / Fast 0.45 decide which groups are asked about in Semi-automatic mode; Guided asks about every group; Fully automatic hides everything except ordinary dates (dates of birth are always hidden). The final preview (on by default) shows items, the original with highlights and the result, lets the person untick items, add missed text (select it or type it, with a type and an optional "always hide" entry), and add "always keep visible" entries. Settings, word lists and tag wording persist in localStorage only (`anonymizer.settings.v1`); documents are never stored. `tools/browser_test.mjs` drives all three modes in real Chrome and checks that no request leaves the local server.

## Pictures

On by default (setting "Replace pictures with grey [IMAGE_n] labels"). Word: pictures, charts and SmartArt (drawing, old-style picture, embedded object, including their fallback copy) become a shaded `[IMAGE_n]` text run; page-background pictures are dropped; every other image relationship (picture bullets, theme fills, pictures inside groups) is pointed at one grey 1x1 PNG, and parts nothing points to are removed. The read-back check (`src/redact/verifypics.ts`) fails the save if any image or embedded object is left. PDF: image areas are found with MuPDF's structured text (`preserve-images`, including off-page), removed with `REDACT_IMAGE_REMOVE` (the image data goes, not just a cover) and replaced by a grey labelled box; the check (`findPdfPictures`) fails the save if the page still draws an image or any image object remains. A PDF with pictures but almost no text is reported as a probable scan. Tests: `tests/pictures.test.ts` (fixtures in /home/claude/work/pics, built with PyMuPDF and python-docx).
