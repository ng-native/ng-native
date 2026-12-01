---
__default__: patch
---

Children that change places while their number stays the same are laid out where they are now, where rows with the same layout styles stayed where they had been.

This is a list sorted or put in another order by `@for`, or children put in another order by the CSS `order` of a flex container. The new order was committed, but React Native keeps the layout of a view given all its children in one call when their number and the layout style in each place are as they were. A view whose child list changes with its length the same, or whose `order` puts its children in another order, is now given them one at a time, as React's renderer gives them, which lays it out again. Any other change to a view's children still gives them in one call, so a child that is only drawn another way costs no layout.
