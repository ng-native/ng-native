---
__default__: patch
---

When a page of another tab is presented over the tab in front, a route above the page that has a param of the same name as the page's, such as `:id` with `track/:id` under it, now gives its guards and resolvers its own value, as in the tab. Before, they were given the page's value.
