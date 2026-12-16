# Third-party software and data

Packages that the built page can contain (from package.json, with their own dependencies):

| Package | Licence |
|---|---|
| @xmldom/xmldom@0.9.12 | MIT |
| compromise@14.21.0 | MIT |
| core-util-is@1.0.3 | MIT |
| efrt@2.9.0 | MIT |
| immediate@3.0.6 | MIT |
| inherits@2.0.4 | ISC |
| isarray@1.0.0 | MIT |
| jszip@3.10.2 | (MIT OR GPL-3.0-or-later) |
| libphonenumber-js@1.13.18 | MIT |
| lie@3.3.0 | MIT |
| mupdf@1.28.6 | AGPL-3.0-or-later |
| pako@1.0.11 | (MIT AND Zlib) |
| pdfjs-dist@6.5.438 | Apache-2.0 |
| process-nextick-args@2.0.1 | MIT |
| readable-stream@2.3.8 | MIT |
| safe-buffer@5.1.2 | MIT |
| setimmediate@1.0.5 | MIT |
| string_decoder@1.1.1 | MIT |
| suffix-thumb@6.1.0 | MIT |
| tldts-core@7.6.9 | MIT |
| tldts@7.6.9 | MIT |
| util-deprecate@1.0.2 | MIT |

Note: **mupdf** (the PDF engine, through mupdf.js) is licensed AGPL-3.0 (or commercially from Artifex). A copy of this app that is made available to users over a network must offer those users its complete source code.

## Name-finding model (public/models)

Derived from spaCy's en_core_web_md (version 3.8; MIT licence, Explosion). The weights were re-exported to plain binary files and the word vectors were stored at half precision (largest change 0.0014). Check the model card for the licences of its training data and vectors before publishing.
