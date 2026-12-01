# LegendKeeper API quirks

## Purged resources can return a rank validation error

Observed in Arkona on 1 December 2026. After a page has been deleted and purged from the trash, `getResource` can
return HTTP 400 `VALIDATION_ERROR` with an issue at `rank` (`Required`) instead of HTTP 404 `NOT_FOUND`.

When a tree pass sees this validation error, it checks the parent's live children listing. If the page is absent,
the pass removes it from the tree and records the deletion. If the page is still listed, it stays stale with a
message asking the owner to move or delete it in the LegendKeeper app. If the listing cannot be confirmed, the page
stays stale.

A create that uses a purged sibling as an anchor can get `Resource <id> not found (after)` or the corresponding
`before` error. The bridge skips stale and unconfirmed siblings when planning placement. If LegendKeeper rejects an
anchor, the bridge marks it stale, lists the parent's children live and tries the revised placement once.
