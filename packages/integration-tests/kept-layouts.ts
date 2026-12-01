/**
 * Which views React Native lays out again after a commit, and which keep the layout they had.
 *
 * As `YogaLayoutableShadowNode.cpp` decides it, for a view cloned with children handed over
 * together (`updateYogaChildren`): it keeps its layout where it has as many children as before,
 * none of them has to be laid out again, and the style in each place is the style that was there.
 * Which child is in each place is not asked, so children alike in style that change places stay
 * where they were. A view whose children are appended one at a time (`appendChild`) is always laid
 * out again. Every commit is laid out, so each is followed here as it is made.
 */
import { isDeepStrictEqual } from 'node:util';
import type { FakeFabric, FakeFabricNode } from '@ng-native/testing';
import { layoutStyle } from './layout.ts';

interface Kept {
  readonly style: Readonly<Record<string, unknown>>;
  /** A text's own words, which it is as large as. */
  readonly text: unknown;
  /** The children committed, and the style each place had. */
  readonly children: readonly number[];
  readonly styles: readonly Readonly<Record<string, unknown>>[];
  /** The children in the order they were last laid out. */
  readonly laid: readonly number[];
}

/** Follow each commit of a fake Fabric, and answer a view's children in the order laid out. */
export function keptLayouts(
  fabric: FakeFabric,
): (node: FakeFabricNode) => readonly FakeFabricNode[] {
  const kept = new Map<number, Kept>();
  const appendedTo = new WeakSet<object>();
  const append = fabric.appendChild.bind(fabric);
  fabric.appendChild = (parent, child) => {
    appendedTo.add(parent);
    return append(parent, child);
  };

  /** Note a view as it is committed, and say whether it is laid out again. */
  const follow = (node: FakeFabricNode): boolean => {
    const was = kept.get(node.reactTag);
    const again = node.children.map(follow);
    const style = layoutStyle(node.props);
    const text = node.props['text'];
    const children = node.children.map((child) => child.reactTag);
    const styles = node.children.map((child) => layoutStyle(child.props));
    const sameStyle = was && text === was.text && isDeepStrictEqual(style, was.style);
    const clean =
      sameStyle &&
      !again.includes(true) &&
      !(appendedTo.has(node) && !isDeepStrictEqual(children, was.children)) &&
      isDeepStrictEqual(styles, was.styles);
    kept.set(node.reactTag, {
      ...{ style, text, children, styles },
      laid: clean ? was.laid : children,
    });
    return !clean;
  };

  const complete = fabric.completeRoot.bind(fabric);
  fabric.completeRoot = (rootTag, set) => {
    complete(rootTag, set);
    for (const node of fabric.committedOn(rootTag)) follow(node);
  };

  return (node) => {
    const laid = kept.get(node.reactTag)?.laid;
    if (!laid) return node.children;
    return [...node.children].sort((a, b) => laid.indexOf(a.reactTag) - laid.indexOf(b.reactTag));
  };
}
