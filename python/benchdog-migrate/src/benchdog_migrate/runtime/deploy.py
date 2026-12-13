"""The deploy phases of the migrations.

A pre-deploy migration runs before the new code is live. A post-deploy migration runs after it.
"""

MARKER = "# benchdog:phase post"
DOC_MARKER = "benchdog:phase post"
HEADER_MARKER = "(post-deploy)"
_QUOTES = ('"""', "'''")


def post_deploy_source(source: str) -> bool:
    """True when the source of a migration says that it is a post-deploy migration.

    The header contains `(post-deploy)`, or a line is `# benchdog:phase post`. The header is
    the comment lines at the start of the file, or the docstring of the module. In the
    docstring, the line `benchdog:phase post` is also the mark.
    """
    header = True
    quote: str | None = None
    for line in source.splitlines():
        text = line.strip()
        if text == MARKER:
            return True
        if quote is not None:
            # A line of the docstring of the module.
            if HEADER_MARKER in text or text.strip("\"'") == DOC_MARKER:
                return True
            if quote in text:
                quote, header = None, False
        elif header and text.startswith("#"):
            if HEADER_MARKER in text:
                return True
        elif header and text.startswith(_QUOTES):
            if HEADER_MARKER in text:
                return True
            if text.count(text[:3]) == 1:
                quote = text[:3]
            else:
                header = False
        elif text:
            header = False
    return False
