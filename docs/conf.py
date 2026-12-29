"""Sphinx settings. Build with: sphinx-build -W --keep-going docs build-docs"""
project = "EXRay"
author = "Aleksandr Motsjonov"
copyright = "Aleksandr Motsjonov. GPL-3.0"

extensions = ["myst_parser", "sphinx_design", "sphinx_copybutton"]
myst_enable_extensions = ["attrs_block", "attrs_inline", "colon_fence", "deflist", "dollarmath"]
myst_heading_anchors = 4

app = "https://soswow.github.io/EXRay/"
samples = "https://raw.githubusercontent.com/AcademySoftwareFoundation"
myst_url_schemes = {
    "http": None,
    "https": None,
    "mailto": None,
    # [Desk.exr](try:ScanLines/Desk.exr) opens a public example in EXRay
    "try": app + "?url=" + samples + "/openexr-images/main/{{path}}",
    "try-raw": app + "?url=" + samples + "/OpenImageIO-images/main/raw/{{path}}",
    # [raw-decode.ts](code:src/raw-decode.ts) shows a source file
    "code": "https://github.com/soswow/EXRay/blob/main/{{path}}",
}

html_theme = "furo"
html_title = "EXRay"
html_static_path = ["static"]
html_css_files = ["style.css"]
html_theme_options = {
    "source_repository": "https://github.com/soswow/EXRay/",
    "source_branch": "main",
    "source_directory": "docs/",
    "footer_icons": [],
}
