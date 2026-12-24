"""The deploy phases of the migrations.

A pre-deploy migration runs before the new code is live. A post-deploy migration runs after it.
"""

from dataclasses import dataclass

MARKER = "# benchdog:phase post"
DOC_MARKER = "benchdog:phase post"
HEADER_MARKER = "(post-deploy)"
_QUOTES = ('"""', "'''")


@dataclass
class _Header:
    """Where a scan of a migration file is: in the header, or in the docstring of the module."""

    open: bool = True
    quote: str | None = None

    def marks(self, text: str) -> bool:
        """True when the line of the header says that the migration is post-deploy."""
        if self.quote is not None:
            return self._in_docstring(text)
        if self.open and text.startswith("#"):
            return HEADER_MARKER in text
        if self.open and text.startswith(_QUOTES):
            return self._start_docstring(text)
        if text:
            self.open = False
        return False

    def _in_docstring(self, text: str) -> bool:
        # A line of the docstring of the module.
        if HEADER_MARKER in text or text.strip("\"'") == DOC_MARKER:
            return True
        if self.quote is not None and self.quote in text:
            self.quote, self.open = None, False
        return False

    def _start_docstring(self, text: str) -> bool:
        if HEADER_MARKER in text:
            return True
        if text.count(text[:3]) == 1:
            self.quote = text[:3]
        else:
            self.open = False
        return False


def post_deploy_source(source: str) -> bool:
    """True when the source of a migration says that it is a post-deploy migration.

    The header contains `(post-deploy)`, or a line is `# benchdog:phase post`. The header is
    the comment lines at the start of the file, or the docstring of the module. In the
    docstring, the line `benchdog:phase post` is also the mark.
    """
    header = _Header()
    for line in source.splitlines():
        text = line.strip()
        if text == MARKER or header.marks(text):
            return True
    return False
