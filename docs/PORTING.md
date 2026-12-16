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
