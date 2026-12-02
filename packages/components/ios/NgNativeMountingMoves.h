// The children a mounting transaction moves within a parent, mounted as only the moves needed.
//
// React Native's differ sends a reorder as a removal and a reinsertion of the children it meets
// out of place: swapping rows 1 and 998 of 1,000 leaves row 1 where it is and removes and
// reinserts the 997 rows after it, and UIKit mounts each, notifying the view and applying every
// prop again. `NgNativePlanMoves` keeps the children whose order already agrees (the longest
// increasing run of their old positions) where they are, and moves only the others, here row 1
// and row 998. A child no step touched can be one of the moved, where the transaction updates it
// (it then carries the view to insert it as); one it does not update stays where it is.
//
// The plan needs the parent's children as mounted before the transaction, which
// `NgNativeMountedChildren` keeps from the steps actually mounted. Plain C++ over the steps' kind,
// parent, child and index, so both run without React Native.
#pragma once

#include <cstddef>
#include <unordered_map>
#include <vector>

struct NgNativeMountStep {
  enum Kind { Create, Delete, Insert, Remove, Update };
  Kind kind;
  // Insert, Remove and Update: the parent.
  int parent;
  // The view created, deleted, inserted, removed or updated.
  int child;
  // Insert and Remove: the position among the parent's children.
  int index;
};

struct NgNativePlannedStep {
  enum Kind {
    // The input step `source`, with `index` (a Remove's or an Insert's, maybe changed).
    Step,
    // A child removed from and inserted into the same parent that stays where it is: `source` is
    // its Insert, `removal` its Remove. Neither is mounted; an update from the view it was removed
    // as to the one it is inserted as takes their place, where the two differ.
    Kept,
    // A child no removal or insertion touched, moved: removed from `parent` at `index`, or
    // inserted into it at `index`, as the view of its Update `source`.
    RemoveUpdated,
    InsertUpdated,
  };
  Kind kind;
  std::size_t source;
  int index;
  std::size_t removal;
  int parent;
};

// The children of each parent as mounted, for the parents created while it watched: a parent
// created before has children it never saw, so it is not known. A step that does not fit what it
// knows (a removal of a child that is not at its index) forgets the parent.
class NgNativeMountedChildren {
 public:
  // The parent's children in order, or null when it is not known.
  const std::vector<int> *childrenOf(int parent) const;
  void mount(const NgNativeMountStep &step);
  std::size_t parentsKnown() const
  {
    return children_.size();
  }

 private:
  std::unordered_map<int, std::vector<int>> children_;
};

// The steps to mount in place of `steps`, in order, given the children as mounted before them.
// Empty when nothing changes: no known parent has a child removed from it and inserted into it
// again, or none can be planned safely (a removal after an insertion, a child removed or inserted
// twice, a step that does not fit the children). A parent that cannot be planned keeps its steps.
std::vector<NgNativePlannedStep> NgNativePlanMoves(
    const std::vector<NgNativeMountStep> &steps,
    const NgNativeMountedChildren &mounted);
