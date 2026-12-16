import { analyze } from "../src/detect";
import { compromiseSpans } from "../src/ner/compromise";
import { report, score } from "./benchmark";
const corpus = process.argv[2];
console.log(report("rules + compromise (no model download)", score(corpus, (text) => analyze(text, { locationLevel: "addresses", ner: compromiseSpans(text) }))));
