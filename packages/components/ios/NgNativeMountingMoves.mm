#include "NgNativeMountingMoves.h"

#include <algorithm>
#include <map>
#include <unordered_set>

const std::vector<int> *NgNativeMountedChildren::childrenOf(int parent) const
{
  auto it = children_.find(parent);
  return it == children_.end() ? nullptr : &it->second;
}

void NgNativeMountedChildren::mount(const NgNativeMountStep &step)
{
  switch (step.kind) {
    case NgNativeMountStep::Create:
      children_[step.child].clear();
      break;
    case NgNativeMountStep::Delete:
      children_.erase(step.child);
      break;
    case NgNativeMountStep::Insert: {
      auto it = children_.find(step.parent);
      if (it == children_.end()) {
        break;
      }
      auto &list = it->second;
      if (step.index < 0 || static_cast<std::size_t>(step.index) > list.size()) {
        children_.erase(it);
        break;
      }
      list.insert(list.begin() + step.index, step.child);
      break;
    }
    case NgNativeMountStep::Remove: {
      auto it = children_.find(step.parent);
      if (it == children_.end()) {
        break;
      }
      auto &list = it->second;
      if (step.index < 0 || static_cast<std::size_t>(step.index) >= list.size() || list[step.index] != step.child) {
        children_.erase(it);
        break;
      }
      list.erase(list.begin() + step.index);
      break;
    }
    case NgNativeMountStep::Update:
      break;
  }
}

namespace {

struct Parent {
  std::vector<std::size_t> removes;
  std::vector<std::size_t> inserts;
  std::vector<NgNativePlannedStep> removePlan;
  std::vector<NgNativePlannedStep> insertPlan;
};

// The indexes into `keys` of the increasing subsequence of `keys` (distinct, each below `range`)
// with the greatest total of `weights`.
std::vector<std::size_t> heaviestIncreasing(const std::vector<long> &keys, const std::vector<long> &weights, std::size_t range)
{
  // A Fenwick tree over the keys: the heaviest chain ending at a key at or below each.
  std::vector<std::pair<long, std::size_t>> tree(range + 1, {0, SIZE_MAX});
  std::vector<std::size_t> previous(keys.size(), SIZE_MAX);
  std::pair<long, std::size_t> best{0, SIZE_MAX};
  for (std::size_t i = 0; i < keys.size(); i++) {
    std::pair<long, std::size_t> below{0, SIZE_MAX};
    for (std::size_t k = static_cast<std::size_t>(keys[i]); k > 0; k -= k & (~k + 1)) {
      if (tree[k].first > below.first) {
        below = tree[k];
      }
    }
    previous[i] = below.second;
    std::pair<long, std::size_t> chain{below.first + weights[i], i};
    for (std::size_t k = static_cast<std::size_t>(keys[i]) + 1; k <= range; k += k & (~k + 1)) {
      if (chain.first > tree[k].first) {
        tree[k] = chain;
      }
    }
    if (chain.first > best.first) {
      best = chain;
    }
  }
  std::vector<std::size_t> picked;
  for (std::size_t i = best.second; i != SIZE_MAX; i = previous[i]) {
    picked.push_back(i);
  }
  std::reverse(picked.begin(), picked.end());
  return picked;
}

// Plans one parent's steps, or answers false to leave them as they are.
bool planParent(
    const std::vector<NgNativeMountStep> &steps,
    const std::vector<int> &before,
    const std::unordered_map<int, std::size_t> &updates,
    int tag,
    Parent &parent)
{
  if (parent.removes.empty() || parent.inserts.empty() || parent.removes.back() > parent.inserts.front()) {
    return false;
  }

  // The children after the steps, mounted on a copy of those before.
  std::unordered_map<int, std::size_t> removalOf;
  std::unordered_map<int, std::size_t> insertionOf;
  std::vector<int> after = before;
  for (std::size_t step : parent.removes) {
    const auto &remove = steps[step];
    if (remove.index < 0 || static_cast<std::size_t>(remove.index) >= after.size() ||
        after[remove.index] != remove.child || !removalOf.emplace(remove.child, step).second) {
      return false;
    }
    after.erase(after.begin() + remove.index);
  }
  bool moves = false;
  for (std::size_t step : parent.inserts) {
    const auto &insert = steps[step];
    if (insert.index < 0 || static_cast<std::size_t>(insert.index) > after.size() ||
        !insertionOf.emplace(insert.child, step).second) {
      return false;
    }
    moves = moves || removalOf.count(insert.child);
    after.insert(after.begin() + insert.index, insert.child);
  }
  if (!moves) {
    return false;
  }

  std::unordered_map<int, long> oldOf;
  oldOf.reserve(before.size());
  for (std::size_t i = 0; i < before.size(); i++) {
    oldOf.emplace(before[i], static_cast<long>(i));
  }

  // The children there before and after, in their new order. One the steps moved, or one they
  // left alone that the transaction updates, may move; any other must stay, which a weight above
  // all the movable ones together makes sure of.
  const long fixed = static_cast<long>(after.size()) + 1;
  std::vector<long> keys;
  std::vector<long> weights;
  std::vector<int> common;
  for (int child : after) {
    auto old = oldOf.find(child);
    if (old == oldOf.end()) {
      continue;
    }
    bool moved = removalOf.count(child) && insertionOf.count(child);
    if (!moved && (removalOf.count(child) || insertionOf.count(child))) {
      // Inserted while already there: not a transaction React Native sends.
      return false;
    }
    keys.push_back(old->second);
    weights.push_back(moved || updates.count(child) ? 1 : fixed);
    common.push_back(child);
  }
  std::unordered_set<int> kept;
  for (std::size_t i : heaviestIncreasing(keys, weights, before.size())) {
    kept.insert(common[i]);
  }
  for (std::size_t i = 0; i < common.size(); i++) {
    if (weights[i] == fixed && !kept.count(common[i])) {
      return false;
    }
  }

  // Removals from the last old position to the first, so each index holds as the one before it
  // goes: the children removed for good, and those moved that do not stay.
  std::vector<NgNativePlannedStep> removals;
  for (std::size_t step : parent.removes) {
    int child = steps[step].child;
    if (!kept.count(child)) {
      removals.push_back({NgNativePlannedStep::Step, step, static_cast<int>(oldOf[child]), 0, tag});
    }
  }
  for (int child : common) {
    if (!kept.count(child) && !removalOf.count(child)) {
      removals.push_back({NgNativePlannedStep::RemoveUpdated, updates.at(child), static_cast<int>(oldOf[child]), 0, tag});
    }
  }
  std::sort(removals.begin(), removals.end(), [](const auto &a, const auto &b) { return a.index > b.index; });
  parent.removePlan = std::move(removals);

  // Insertions from the first new position to the last, so everything before each is in place.
  for (std::size_t i = 0; i < after.size(); i++) {
    int child = after[i];
    int index = static_cast<int>(i);
    bool there = oldOf.count(child);
    if (there && kept.count(child)) {
      if (insertionOf.count(child)) {
        parent.insertPlan.push_back({NgNativePlannedStep::Kept, insertionOf[child], index, removalOf[child], tag});
      }
    } else if (there && !insertionOf.count(child)) {
      parent.insertPlan.push_back({NgNativePlannedStep::InsertUpdated, updates.at(child), index, 0, tag});
    } else {
      parent.insertPlan.push_back({NgNativePlannedStep::Step, insertionOf[child], index, 0, tag});
    }
  }
  return true;
}

} // namespace

std::vector<NgNativePlannedStep> NgNativePlanMoves(
    const std::vector<NgNativeMountStep> &steps,
    const NgNativeMountedChildren &mounted)
{
  // Parents in the order of their tags, so a plan does not depend on hashing.
  std::map<int, Parent> parents;
  std::unordered_map<int, std::size_t> updates;
  for (std::size_t i = 0; i < steps.size(); i++) {
    const auto &step = steps[i];
    if (step.kind == NgNativeMountStep::Remove) {
      parents[step.parent].removes.push_back(i);
    } else if (step.kind == NgNativeMountStep::Insert) {
      parents[step.parent].inserts.push_back(i);
    } else if (step.kind == NgNativeMountStep::Update) {
      updates[step.child] = i;
    }
  }

  // For each step, the parent whose plan replaces it.
  std::unordered_map<std::size_t, Parent *> planned;
  for (auto &[tag, parent] : parents) {
    const auto *before = mounted.childrenOf(tag);
    if (before == nullptr || !planParent(steps, *before, updates, tag, parent)) {
      continue;
    }
    for (std::size_t step : parent.removes) {
      planned[step] = &parent;
    }
    for (std::size_t step : parent.inserts) {
      planned[step] = &parent;
    }
  }
  if (planned.empty()) {
    return {};
  }

  // A parent's removals go where its first was, and its insertions where its last was: a removal
  // moved earlier and an insertion moved later still see every other step as before.
  std::vector<NgNativePlannedStep> plan;
  plan.reserve(steps.size());
  for (std::size_t i = 0; i < steps.size(); i++) {
    auto it = planned.find(i);
    if (it == planned.end()) {
      plan.push_back({NgNativePlannedStep::Step, i, steps[i].index, 0, steps[i].parent});
      continue;
    }
    Parent &parent = *it->second;
    if (i == parent.removes.front()) {
      plan.insert(plan.end(), parent.removePlan.begin(), parent.removePlan.end());
    }
    if (i == parent.inserts.back()) {
      plan.insert(plan.end(), parent.insertPlan.begin(), parent.insertPlan.end());
    }
  }
  return plan;
}
