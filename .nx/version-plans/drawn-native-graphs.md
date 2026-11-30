---
__default__: patch
---

On iOS with React Native's older animated module, a transform changed again and again and then taken away is drawn taken away, where the view could stay where it had been moved until something else in the app was animated.

React Native uses that module unless `cxxNativeAnimatedEnabled` is on, and Expo Go for SDK 58 has it off. A view whose transform, opacity or background is changed again within a second of the last change is handed to a native animated graph, which paints the changes after that. One that needs another graph, such as a transform with other entries or none, is now drawn with nothing else to animate, and so is a transform of nothing set on a view an animation has let go. The module draws when a value is set, when an animation starts, stops or runs, or when an event feeds a value, and making one of these graphs did none of those. Graphs driven by a scroll view are as they were.
