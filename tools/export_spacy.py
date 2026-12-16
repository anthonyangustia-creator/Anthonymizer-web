"""Export the spaCy NER model (en_core_web_md) to compact files that the browser can load.

Needs: pip install spacy==3.8.* and the en_core_web_md model (the one the desktop app uses).
Usage:  python tools/export_spacy.py <output dir>

Writes (the files are not committed to git; they are served as static files):
  manifest.json      array names, shapes and byte offsets, NER actions, constants
  weights.bin        float32 arrays of the NER network, concatenated
  vectors.bin        float16 word vectors (vectors.f16.bin), 20,000 rows x 300
  vector_keys.bin    684,830 word-hash keys (uint64, sorted) followed by their row numbers (uint16)
  tokenizer.json     tokenizer regexes and special-case rules, word normalisation tables
"""
import json
import sys
from pathlib import Path

import numpy as np
import spacy
from spacy.lang.norm_exceptions import BASE_NORMS
from spacy.symbols import IDS as SYMBOLS

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
nlp = spacy.load("en_core_web_md")
ner = nlp.get_pipe("ner")
model = ner.model

# ---- the network weights, found by walking the layer tree
found = {"hashembed": [], "maxout": [], "layernorm": [], "linear": [], "static_vectors": [], "precomputable_affine": []}


def walk(m):
    if m.name in found:
        found[m.name].append(m)
    for layer in m.layers:
        walk(layer)


walk(model)
arrays = {}


def put(name, arr):
    arrays[name] = np.ascontiguousarray(np.asarray(arr, dtype="<f4"))


# the tree is walked from the top, so the order is the same on every run
assert len(found["hashembed"]) == 4, [len(v) for v in found.values()]
for i, m in enumerate(found["hashembed"]):
    put(f"embed{i}.E", m.get_param("E"))
    assert m.attrs["seed"] == 8 + i
put("static.W", found["static_vectors"][0].get_param("W"))
assert len(found["maxout"]) == 5 and len(found["layernorm"]) == 5, (len(found["maxout"]), len(found["layernorm"]))
for i, (mo, ln) in enumerate(zip(found["maxout"], found["layernorm"])):
    put(f"mix{i}.W", mo.get_param("W"))
    put(f"mix{i}.b", mo.get_param("b"))
    put(f"mix{i}.G", ln.get_param("G"))
    put(f"mix{i}.beta", ln.get_param("b"))
assert len(found["linear"]) == 2, len(found["linear"])
put("proj.W", found["linear"][0].get_param("W"))
put("proj.b", found["linear"][0].get_param("b"))
put("upper.W", found["linear"][1].get_param("W"))
put("upper.b", found["linear"][1].get_param("b"))
pa = found["precomputable_affine"][0]
put("lower.W", pa.get_param("W"))
put("lower.b", pa.get_param("b"))
put("lower.pad", pa.get_param("pad"))

manifest = {"arrays": {}, "constants": {"seeds": [8, 9, 10, 11], "rows": [5000, 1000, 2500, 2500], "width": 96, "windowDepth": 4, "nP": 3, "nF": 3, "hidden": 64, "lowerP": 2}}
blob = bytearray()
for name, arr in arrays.items():
    manifest["arrays"][name] = {"shape": list(arr.shape), "offset": len(blob)}
    blob += arr.tobytes()
(out / "weights.bin").write_bytes(bytes(blob))

# ---- actions: class index -> (move, label)
moves = ner.moves
actions = [moves.get_class_name(i) for i in range(moves.n_moves)]
manifest["actions"] = actions
manifest["labels"] = list(ner.labels)

# ---- word vectors and the key -> row table
vec = nlp.vocab.vectors
(out / "vectors.f16.bin").write_bytes(np.ascontiguousarray(vec.data, dtype="<f2").tobytes()) # half precision: max error 0.0014, half the download
keys = np.fromiter(vec.key2row.keys(), dtype="<u8", count=len(vec.key2row))
rows = np.fromiter(vec.key2row.values(), dtype="<u2", count=len(vec.key2row))
order = np.argsort(keys)
(out / "vector_keys.bin").write_bytes(keys[order].tobytes() + rows[order].tobytes())
manifest["vectors"] = {"rows": int(vec.data.shape[0]), "dim": int(vec.data.shape[1]), "keys": int(len(keys)), "dtype": "f16", "file": "vectors.f16.bin"}

# ---- tokenizer
tk = nlp.tokenizer
rules = {}
for k, toks in tk.rules.items():
    # attribute 65 is ORTH, 67 is NORM
    rules[k] = [{"orth": t[65], **({"norm": t[67]} if 67 in t else {})} for t in toks]
(out / "tokenizer.json").write_text(
    json.dumps(
        {
            "prefix": tk.prefix_search.__self__.pattern,
            "suffix": tk.suffix_search.__self__.pattern,
            "infix": tk.infix_finditer.__self__.pattern,
            "url": tk.url_match.__self__.pattern,
            "rules": rules,
            "lexemeNorm": dict(nlp.vocab.lookups.get_table("lexeme_norm")),
            "baseNorms": dict(BASE_NORMS),
            # spaCy's string store gives these strings small fixed ids ("X", "mark", "PERSON"...) instead of a hash
            "symbols": {k: int(v) for k, v in SYMBOLS.items()},
        },
        ensure_ascii=False,
    ),
    encoding="utf-8",
)
(out / "manifest.json").write_text(json.dumps(manifest, indent=1))
print({p.name: p.stat().st_size for p in sorted(out.iterdir())})
print("actions", actions[:8], "...", len(actions))
