"""Reference results from Hondana (fugashi + its Anki matcher) that test/parity.test.mjs compares with.

Run with Hondana's Python:  <hondana>/.venv/Scripts/python test/make-reference.py <hondana folder>
Reads Hondana's saved Anki words and sentences from your cards, so the output stays out of git.
"""
import glob
import json
import os
import re
import sys

HONDANA = sys.argv[1]
sys.path.insert(0, HONDANA)
from reader import config, epub_library, furigana, known_words  # noqa: E402

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "reference")
FEATURES = ("pos1", "pos2", "pos3", "pos4", "cType", "cForm", "lForm", "lemma", "orthBase", "kana")


def corpus():
    known_words.configure(config.load()["anki"])
    ids = known_words.anki("findNotes", query="Sentence:_* OR Expression:_*")
    lines = []
    for start in range(0, len(ids), 1000):
        for note in known_words.anki("notesInfo", notes=ids[start:start + 1000]):
            for name in ("Sentence", "Expression"):
                value = known_words.field_text(note["fields"].get(name, {}).get("value", "").replace("<br>", "\n"))
                lines.extend(value.split("\n"))
    for path in glob.glob(os.path.join(HONDANA, "graded-readers", "*", "*.epub")):
        lines.extend(epub_text(path))
    seen = dict.fromkeys(line.strip() for line in lines)
    return [line for line in seen if line and known_words.JAPANESE.search(line) and len(line) < 200]


def epub_text(path):
    import zipfile
    with zipfile.ZipFile(path) as book:
        for name in book.namelist():
            if name.endswith((".xhtml", ".html")):
                for block in re.findall(r"<(?:p|h\d)\b[^>]*>(.*?)</(?:p|h\d)>", book.read(name).decode("utf-8"), re.S):
                    yield re.sub(r"\s+", " ", known_words.field_text(block))


def main():
    os.makedirs(OUT, exist_ok=True)
    lines = corpus()
    saved = known_words.read_json(os.path.join(known_words.CACHE_DIR, "anki-words.json"))
    words = known_words.word_sets(saved, offline=True)
    tagger = furigana._tagger()
    annotate = known_words.annotator(words)
    with open(os.path.join(OUT, "words.json"), "w", encoding="utf-8") as file:
        json.dump({status: saved[status] for status in known_words.STATUSES}, file, ensure_ascii=False)
    with open(os.path.join(OUT, "lines.jsonl"), "w", encoding="utf-8") as file:
        for line in lines:
            tokens = [[t.surface, *(getattr(t.feature, name) for name in FEATURES)] for t in tagger(line)]
            file.write(json.dumps([line, tokens, annotate(line)], ensure_ascii=False) + "\n")
    print(len(lines), "lines")


main()
