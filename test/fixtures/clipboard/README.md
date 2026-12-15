# Clipboard fixtures (W4c.1, ADR 0122)

Hand-made HTML in the shape each source puts on the clipboard, for the paste cleaner's tests
(`test/ui/w4c1-paste.test.ts`). None is copied from a live service or a real document: the names and words are made up,
and the markup only imitates each source's habits (LegendKeeper's ProseMirror slices and mention spans, Google Docs'
`docs-internal-guid` wrapper and style-only emphasis, Word's `Mso` classes, conditional comments and list paragraphs,
an ordinary web page's classes, scripts, images and unsafe links).
