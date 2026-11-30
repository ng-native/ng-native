---
__default__: patch
---

A page of another tab presented over the tab in front after `router.resetConfig()` now runs the routes the router was given in the reset. Before, a page presented once before the reset kept the copy of its old routes: with the routes read back from `router.config`, the sheet came up empty, or a page such as `library/new` was matched by `library/:id`, and with the tab's routes replaced, the old guards and page ran. A url naming a page whose route the reset took away now fails as Angular does for any url with no such route.
