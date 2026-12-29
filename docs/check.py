#!/usr/bin/env python3
"""Check the documentation against the app's source, without building either."""
import re
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
pages = {p.relative_to(root / "docs"): p.read_text(encoding="utf-8") for p in sorted((root / "docs").rglob("*.md"))}
text = "\n".join(pages.values())
problems = []


def read(path):
    return (root / path).read_text(encoding="utf-8")


def compare(what, app, documented):
    problems.extend(f"{what} {name} is missing" for name in sorted(app - documented))
    problems.extend(f"{what} {name} is listed but does not exist" for name in sorted(documented - app))


# Shortcuts: the keydown handler in main.ts, and the first table of shortcuts.md
handler = re.search(r"const actions: Record<string, \(\) => void> = \{(.*?)\n  \};", read("src/main.ts"), re.S)[1]
keys = {a or b for a, b in re.findall(r"^    (?:'(.+?)'|(\w+)): \(?", handler, re.M)}
table = pages[Path("app/shortcuts.md")].split("## Mouse")[0]
listed = {key for row in re.findall(r"^\| (`.*?) \|", table, re.M) for key in re.findall(r"`(.+?)`", row)}
compare("Shortcut", {k.upper() for k in keys}, {"ESCAPE" if k == "Esc" else k.upper() for k in listed})

# Names of choices in menus, levels and sensor areas have to be somewhere in the text.
for path in ("src/types.ts", "src/display.ts", "src/gamut.ts", "src/colormaps.ts", "src/raw-decode.ts", "src/main.ts"):
    for label in re.findall(r"\blabel: '([^'$]+)'", read(path)):
        if label not in text:
            problems.append(f"'{label}' ({path}) is not described")

# Buttons with a visible name
for label in re.findall(r"<button [^>]*>([A-Z][\w₂ ]+)</button>", read("index.html")):
    if f"**{label}**" not in text:
        problems.append(f"The button '{label}' is not described")

# Links from the app to the documentation
for page in re.findall(r'href="https://soswow\.github\.io/EXRay/docs/([\w/-]+)\.html', read("index.html")):
    if Path(f"{page}.md") not in pages:
        problems.append(f"index.html links to {page}.html, which does not exist")

# Pictures: each one is used, exists and can be taken again.
used = set(re.findall(r"\bimg/([\w-]+)\.webp", text))
files = {p.stem for p in (root / "docs/img").glob("*")}
shots = set(re.findall(r"^\s*(?:\{ )?name: '([\w-]+)'", read("docs/shot-list.mjs"), re.M))
problems.extend(f"img/{name}.webp is shown but does not exist" for name in sorted(used - files))
problems.extend(f"img/{name}.webp is not used" for name in sorted(files - used))
problems.extend(f"img/{name}.webp is not in shot-list.mjs" for name in sorted(files - shots))

print("\n".join(problems) or "Documentation checks passed.")
sys.exit(bool(problems))
