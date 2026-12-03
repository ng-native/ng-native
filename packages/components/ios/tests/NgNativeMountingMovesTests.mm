// Unit tests for NgNativePlanMoves, NgNativeApplyPlannedMoves and NgNativeMountedChildren: the
// moves a mounting transaction makes within a parent, mounted as only the moves needed. Each test
// mounts a transaction's steps as they come and as planned (through NgNativeApplyPlannedMoves, on
// stand-in mutations) on a model of the children, and checks the two end alike and how many
// removals and insertions the plan mounts.
#import <XCTest/XCTest.h>

#include <algorithm>
#include <map>
#include <numeric>
#include <random>
#include <set>
#include <tuple>
#include <vector>

#include "../NgNativeMountingHooksVersion.h"
#include "../NgNativeMountingMoves.h"

using Step = NgNativeMountStep;
using Planned = NgNativePlannedStep;
using Children = std::map<int, std::vector<int>>;

static Step removal(int parent, int child, int index)
{
  return {Step::Remove, parent, child, index};
}

static Step insertion(int parent, int child, int index)
{
  return {Step::Insert, parent, child, index};
}

static Step update(int parent, int child)
{
  return {Step::Update, parent, child, -1};
}

static Step create(int child)
{
  return {Step::Create, 0, child, -1};
}

static Step destroy(int child)
{
  return {Step::Delete, 0, child, -1};
}

// React Native's differ for one parent's children going from `before` to `after` (its
// `calculateShadowViewMutations` for children with keys and no flattening): past the children
// both start with, it walks both lists, inserts a new child it meets out of place, and removes an
// old one once the new one has been inserted or when it is gone. Removals come last first, then
// insertions first first. A child whose position changes is updated (its layout), before both.
static void differ(int parent, const std::vector<int> &before, const std::vector<int> &after, std::vector<Step> &updates,
                   std::vector<Step> &removes, std::vector<Step> &inserts, bool updateMoved = true)
{
  std::size_t oldIndex = 0, newIndex = 0;
  while (oldIndex < before.size() && newIndex < after.size() && before[oldIndex] == after[newIndex]) {
    oldIndex++;
    newIndex++;
  }
  std::set<int> remaining(after.begin() + newIndex, after.end());
  std::set<int> inserted;
  std::vector<Step> parentRemoves;
  while (oldIndex < before.size() || newIndex < after.size()) {
    bool haveOld = oldIndex < before.size();
    bool haveNew = newIndex < after.size();
    if (haveOld && haveNew && before[oldIndex] == after[newIndex]) {
      oldIndex++;
      newIndex++;
      continue;
    }
    if (haveOld) {
      int old = before[oldIndex];
      if (inserted.count(old) || !remaining.count(old)) {
        parentRemoves.push_back(removal(parent, old, static_cast<int>(oldIndex)));
        oldIndex++;
        continue;
      }
    }
    inserts.push_back(insertion(parent, after[newIndex], static_cast<int>(newIndex)));
    inserted.insert(after[newIndex]);
    newIndex++;
  }
  removes.insert(removes.end(), parentRemoves.rbegin(), parentRemoves.rend());
  if (updateMoved) {
    for (std::size_t i = 0; i < after.size(); i++) {
      auto old = std::find(before.begin(), before.end(), after[i]);
      if (old != before.end() && static_cast<std::size_t>(old - before.begin()) != i) {
        updates.push_back(update(parent, after[i]));
      }
    }
  }
}

static std::vector<Step> transaction(const std::vector<Step> &updates, const std::vector<Step> &removes,
                                     const std::vector<Step> &inserts)
{
  std::vector<Step> steps = updates;
  steps.insert(steps.end(), removes.begin(), removes.end());
  steps.insert(steps.end(), inserts.begin(), inserts.end());
  return steps;
}

// What NgNativeMountedChildren knows of `children`: each parent created, then its children
// inserted.
static NgNativeMountedChildren mountedFrom(const Children &children)
{
  NgNativeMountedChildren mounted;
  for (const auto &[parent, list] : children) {
    mounted.mount(create(parent));
    for (std::size_t i = 0; i < list.size(); i++) {
      mounted.mount(insertion(parent, list[i], static_cast<int>(i)));
    }
  }
  return mounted;
}

struct Mounted {
  Children children;
  int removes = 0;
  int inserts = 0;
  int kept = 0;
  // Where each step of the transaction ran, by its index there, for the order of the plan.
  std::map<std::size_t, std::size_t> ranAt;
  std::vector<Step> steps;
  bool valid = true;
};

static void mountStep(Mounted &mounted, const Step &step, std::size_t source, std::size_t at)
{
  mounted.ranAt[source] = at;
  mounted.steps.push_back(step);
  if (step.kind != Step::Remove && step.kind != Step::Insert) {
    return;
  }
  auto &list = mounted.children[step.parent];
  if (step.kind == Step::Remove) {
    mounted.removes++;
    if (step.index < 0 || static_cast<std::size_t>(step.index) >= list.size() || list[step.index] != step.child) {
      mounted.valid = false;
      return;
    }
    list.erase(list.begin() + step.index);
  } else {
    mounted.inserts++;
    if (step.index < 0 || static_cast<std::size_t>(step.index) > list.size()) {
      mounted.valid = false;
      return;
    }
    list.insert(list.begin() + step.index, step.child);
  }
}

static Mounted mountAsSent(const Children &children, const std::vector<Step> &steps)
{
  Mounted mounted{children};
  for (std::size_t i = 0; i < steps.size(); i++) {
    mountStep(mounted, steps[i], i, i);
  }
  return mounted;
}

// A mutation for NgNativeApplyPlannedMoves: its step, the version of the view's props it carries
// (a removal the old view's, an insertion and an update the new view's, an update also the old),
// and the transaction's step it came from.
struct FakeMutation {
  Step step;
  int oldVersion = 0;
  int newVersion = 0;
  std::size_t source = SIZE_MAX;
  // An update made for a child kept in place: the removal it stands for too.
  std::size_t removal = SIZE_MAX;
};

struct FakeOps {
  using Mutation = FakeMutation;
  static Step stepOf(const FakeMutation &mutation)
  {
    return mutation.step;
  }
  static void setIndex(FakeMutation &mutation, int index)
  {
    mutation.step.index = index;
  }
  static bool sameView(const FakeMutation &removal, const FakeMutation &insertion)
  {
    return removal.step.child == insertion.step.child && removal.oldVersion == insertion.newVersion;
  }
  static FakeMutation update(const FakeMutation &removal, const FakeMutation &insertion)
  {
    return {{Step::Update, insertion.step.parent, insertion.step.child, -1},
            removal.oldVersion,
            insertion.newVersion,
            insertion.source,
            removal.source};
  }
  static FakeMutation remove(int parent, const FakeMutation &update, int index)
  {
    return {{Step::Remove, parent, update.step.child, index}, update.newVersion, 0, update.source};
  }
  static FakeMutation insert(int parent, const FakeMutation &update, int index)
  {
    return {{Step::Insert, parent, update.step.child, index}, 0, update.newVersion, update.source};
  }
};

// The transaction's steps as mutations: an insertion and an update carry a view newer than a
// removal's, so a child kept in place gets an update.
static std::vector<FakeMutation> mutationsOf(const std::vector<Step> &steps)
{
  std::vector<FakeMutation> mutations;
  for (std::size_t i = 0; i < steps.size(); i++) {
    bool newer = steps[i].kind == Step::Insert || steps[i].kind == Step::Update;
    mutations.push_back({steps[i], 0, newer ? 1 : 0, i});
  }
  return mutations;
}

static Mounted mountAsPlanned(const Children &children, const std::vector<Step> &steps)
{
  auto mutations = mutationsOf(steps);
  NgNativeApplyPlannedMoves<FakeOps>(mutations, mountedFrom(children));
  Mounted mounted{children};
  for (std::size_t at = 0; at < mutations.size(); at++) {
    const auto &mutation = mutations[at];
    if (mutation.removal != SIZE_MAX) {
      mounted.kept++;
      mounted.ranAt[mutation.removal] = at;
    }
    mountStep(mounted, mutation.step, mutation.source, at);
  }
  return mounted;
}

static std::vector<int> range(int from, int to)
{
  std::vector<int> list(to - from);
  std::iota(list.begin(), list.end(), from);
  return list;
}

@interface NgNativeMountingMovesTests : XCTestCase
@end

@implementation NgNativeMountingMovesTests

// Mounts `steps` both ways from `children`, checks both are valid and end alike, and answers the
// planned mount.
- (Mounted)mount:(const std::vector<Step> &)steps on:(const Children &)children
{
  Mounted sent = mountAsSent(children, steps);
  XCTAssertTrue(sent.valid, @"the steps as sent do not mount");
  Mounted planned = mountAsPlanned(children, steps);
  XCTAssertTrue(planned.valid, @"the planned steps do not mount");
  XCTAssertTrue(sent.children == planned.children, @"the plan ends with other children");
  return planned;
}

- (std::vector<Step>)reorder:(const std::vector<int> &)before to:(const std::vector<int> &)after in:(int)parent
{
  std::vector<Step> updates, removes, inserts;
  differ(parent, before, after, updates, removes, inserts);
  return transaction(updates, removes, inserts);
}

- (void)testSwapsTwoRowsOfAThousandWithTwoMoves
{
  auto before = range(0, 1000);
  auto after = before;
  std::swap(after[1], after[998]);
  auto steps = [self reorder:before to:after in:1];
  Mounted sent = mountAsSent({{1, before}}, steps);
  XCTAssertEqual(sent.removes, 997);
  XCTAssertEqual(sent.inserts, 997);
  Mounted mounted = [self mount:steps on:{{1, before}}];
  XCTAssertEqual(mounted.removes, 2);
  XCTAssertEqual(mounted.inserts, 2);
  XCTAssertTrue(mounted.children[1] == after);
}

- (void)testLeavesAChildTheTransactionDoesNotUpdateWhereItIs
{
  // Without an update for row 1, which the differ leaves in place, it cannot be moved: the rows
  // the differ moved are moved, as sent.
  auto before = range(0, 20);
  auto after = before;
  std::swap(after[1], after[18]);
  std::vector<Step> updates, removes, inserts;
  differ(1, before, after, updates, removes, inserts, false);
  Mounted mounted = [self mount:transaction(updates, removes, inserts) on:{{1, before}}];
  XCTAssertEqual(mounted.removes, 17);
  XCTAssertEqual(mounted.inserts, 17);
}

- (void)testMovesOneChildToTheFrontOrTheBack
{
  auto before = range(0, 10);
  std::vector<int> front{7, 0, 1, 2, 3, 4, 5, 6, 8, 9};
  Mounted toFront = [self mount:[self reorder:before to:front in:1] on:{{1, before}}];
  XCTAssertEqual(toFront.removes, 1);
  XCTAssertEqual(toFront.inserts, 1);

  std::vector<int> back{0, 1, 3, 4, 5, 6, 7, 8, 9, 2};
  Mounted toBack = [self mount:[self reorder:before to:back in:1] on:{{1, before}}];
  XCTAssertEqual(toBack.removes, 1);
  XCTAssertEqual(toBack.inserts, 1);
}

- (void)testMovesOnlyTheChildrenOutsideTheLongestRunInOrder
{
  auto before = range(0, 8);
  // 1, 2, 4, 6 and 7 keep their order; 5, 0 and 3 move.
  std::vector<int> after{5, 1, 2, 0, 4, 6, 3, 7};
  Mounted mounted = [self mount:[self reorder:before to:after in:1] on:{{1, before}}];
  XCTAssertEqual(mounted.removes, 3);
  XCTAssertEqual(mounted.inserts, 3);
}

- (void)testPlansTwoParentsInOneTransactionApart
{
  auto first = range(0, 6);
  auto second = range(100, 106);
  std::vector<int> firstAfter{0, 4, 2, 3, 1, 5};
  std::vector<int> secondAfter{105, 100, 101, 102, 103, 104};
  std::vector<Step> updates, removes, inserts;
  differ(1, first, firstAfter, updates, removes, inserts);
  differ(2, second, secondAfter, updates, removes, inserts);
  Mounted mounted = [self mount:transaction(updates, removes, inserts) on:{{1, first}, {2, second}}];
  XCTAssertTrue(mounted.children[1] == firstAfter);
  XCTAssertTrue(mounted.children[2] == secondAfter);
  XCTAssertEqual(mounted.removes, 3);
  XCTAssertEqual(mounted.inserts, 3);
}

- (void)testLeavesARemovalAndAnInsertionOfDifferentChildrenAlone
{
  auto before = range(0, 5);
  std::vector<Step> steps{removal(1, 2, 2), destroy(2), create(9), insertion(1, 9, 2)};
  XCTAssertTrue(NgNativePlanMoves(steps, mountedFrom({{1, before}})).empty());
  Mounted mounted = [self mount:steps on:{{1, before}}];
  XCTAssertTrue((mounted.children[1] == std::vector<int>{0, 1, 9, 3, 4}));
}

- (void)testMountsAChildMovedToAnotherParentAsSent
{
  // 3 goes from parent 1 to parent 2 while 1 and 4 swap in parent 1.
  Children children{{1, range(0, 6)}, {2, {10, 11}}};
  std::vector<Step> steps{
      removal(1, 4, 4), removal(1, 3, 3), removal(1, 2, 2), removal(1, 1, 1),
      insertion(1, 4, 1), insertion(1, 2, 2), insertion(2, 3, 1), insertion(1, 1, 3),
  };
  XCTAssertFalse(NgNativePlanMoves(steps, mountedFrom(children)).empty());
  Mounted mounted = [self mount:steps on:children];
  XCTAssertTrue((mounted.children[1] == std::vector<int>{0, 4, 2, 1, 5}));
  XCTAssertTrue((mounted.children[2] == std::vector<int>{10, 3, 11}));
  // 3 is still removed from 1 and inserted into 2, after its removal.
  XCTAssertLessThan(mounted.ranAt[1], mounted.ranAt[6]);
  XCTAssertEqual(mounted.removes, 3);
  XCTAssertEqual(mounted.inserts, 3);
}

- (void)testKeepsUpdatesDeletesAndCreatesInPlaceAroundThePlan
{
  // 1 and 3 swap, 2 is removed and deleted, 9 is created and inserted, and 1 is updated.
  std::vector<Step> steps{
      update(1, 1),
      removal(1, 3, 3), removal(1, 2, 2), removal(1, 1, 1),
      destroy(2), create(9),
      insertion(1, 3, 1), insertion(1, 9, 2), insertion(1, 1, 3),
  };
  Mounted mounted = [self mount:steps on:{{1, range(0, 5)}}];
  XCTAssertTrue((mounted.children[1] == std::vector<int>{0, 3, 9, 1, 4}));
  // The delete of 2 runs after its removal, the insertion of 9 after its creation.
  XCTAssertLessThan(mounted.ranAt[2], mounted.ranAt[4]);
  XCTAssertLessThan(mounted.ranAt[5], mounted.ranAt[7]);
  XCTAssertEqual(mounted.ranAt[0], 0u);
  XCTAssertEqual(mounted.removes, 2);
  XCTAssertEqual(mounted.inserts, 2);
}

- (void)testPairsAChildThatStaysWithItsRemoval
{
  std::vector<Step> steps{removal(1, 2, 2), removal(1, 1, 1), insertion(1, 2, 1), insertion(1, 1, 2)};
  auto plan = NgNativePlanMoves(steps, mountedFrom({{1, range(0, 4)}}));
  std::size_t kept = 0;
  for (const auto &planned : plan) {
    if (planned.kind == Planned::Kept) {
      kept++;
      XCTAssertEqual(steps[planned.removal].kind, Step::Remove);
      XCTAssertEqual(steps[planned.removal].child, steps[planned.source].child);
    }
  }
  XCTAssertEqual(kept, 1u);
}

- (void)testLeavesAParentAloneWhereARemovalFollowsAnInsertion
{
  // Mounted in this order the children end as 0 2 1 3; with both removals first, as 2 0 1 3.
  std::vector<Step> steps{removal(1, 0, 0), insertion(1, 0, 1), removal(1, 1, 0), insertion(1, 1, 2)};
  XCTAssertTrue(NgNativePlanMoves(steps, mountedFrom({{1, range(0, 4)}})).empty());
  [self mount:steps on:{{1, range(0, 4)}}];
}

- (void)testLeavesAParentItDoesNotKnowAlone
{
  auto before = range(0, 10);
  auto after = before;
  std::swap(after[1], after[8]);
  auto steps = [self reorder:before to:after in:1];
  XCTAssertTrue(NgNativePlanMoves(steps, NgNativeMountedChildren{}).empty());
  // A removal that does not fit what it knows: it forgets the parent rather than plan from it.
  auto mounted = mountedFrom({{1, before}});
  mounted.mount(removal(1, 7, 3));
  XCTAssertTrue(mounted.childrenOf(1) == nullptr);
  XCTAssertTrue(NgNativePlanMoves(steps, mounted).empty());
}

- (void)testKnowsTheChildrenOfParentsCreatedWhileItWatched
{
  NgNativeMountedChildren mounted;
  // Inserted into a parent created before: not known.
  mounted.mount(insertion(5, 50, 0));
  XCTAssertTrue(mounted.childrenOf(5) == nullptr);
  mounted.mount(create(1));
  mounted.mount(insertion(1, 10, 0));
  mounted.mount(insertion(1, 12, 1));
  mounted.mount(insertion(1, 11, 1));
  XCTAssertTrue((*mounted.childrenOf(1) == std::vector<int>{10, 11, 12}));
  mounted.mount(removal(1, 10, 0));
  XCTAssertTrue((*mounted.childrenOf(1) == std::vector<int>{11, 12}));
  // An insertion past the end does not fit either.
  mounted.mount(insertion(1, 13, 3));
  XCTAssertTrue(mounted.childrenOf(1) == nullptr);
  mounted.mount(create(2));
  mounted.mount(destroy(2));
  XCTAssertTrue(mounted.childrenOf(2) == nullptr);
  XCTAssertEqual(mounted.parentsKnown(), 0u);
}

- (void)testUpdatesAChildKeptInPlaceFromTheViewRemovedToTheViewInserted
{
  // 1 and 2 swap; one of them stays where it is, and its removal and insertion become an update.
  std::vector<Step> steps{removal(1, 2, 2), removal(1, 1, 1), insertion(1, 2, 1), insertion(1, 1, 2)};
  auto mutations = mutationsOf(steps);
  mutations[0].oldVersion = 3;
  mutations[1].oldVersion = 3;
  mutations[2].newVersion = 4;
  mutations[3].newVersion = 4;
  NgNativeApplyPlannedMoves<FakeOps>(mutations, mountedFrom({{1, range(0, 4)}}));
  int updates = 0, removes = 0, inserts = 0;
  for (const auto &mutation : mutations) {
    if (mutation.step.kind == Step::Update) {
      updates++;
      XCTAssertEqual(mutation.step.parent, 1);
      XCTAssertEqual(mutation.oldVersion, 3);
      XCTAssertEqual(mutation.newVersion, 4);
      XCTAssertEqual(steps[mutation.removal].child, mutation.step.child);
      XCTAssertEqual(steps[mutation.source].child, mutation.step.child);
      XCTAssertEqual(steps[mutation.source].kind, Step::Insert);
    }
    removes += mutation.step.kind == Step::Remove;
    inserts += mutation.step.kind == Step::Insert;
  }
  XCTAssertEqual(updates, 1);
  XCTAssertEqual(removes, 1);
  XCTAssertEqual(inserts, 1);
}

- (void)testAddsNoUpdateForAChildKeptInPlaceAsItWas
{
  // The view inserted is the one removed, as React Native's differ sends it: nothing to update.
  std::vector<Step> steps{removal(1, 2, 2), removal(1, 1, 1), insertion(1, 2, 1), insertion(1, 1, 2)};
  auto mutations = mutationsOf(steps);
  for (auto &mutation : mutations) {
    mutation.oldVersion = 5;
    mutation.newVersion = 5;
  }
  NgNativeApplyPlannedMoves<FakeOps>(mutations, mountedFrom({{1, range(0, 4)}}));
  XCTAssertEqual(mutations.size(), 2u);
  for (const auto &mutation : mutations) {
    XCTAssertNotEqual(mutation.step.kind, Step::Update);
  }
}

- (void)testMountsTheRemovalsAndInsertionsAtThePlannedIndexes
{
  // 0 and 4 trade ends, each removal at its index as mounted after the one before; the plan
  // removes 4 first, at its old index.
  std::vector<Step> steps{removal(1, 0, 0), removal(1, 4, 3), insertion(1, 4, 0), insertion(1, 0, 4)};
  auto mutations = mutationsOf(steps);
  NgNativeApplyPlannedMoves<FakeOps>(mutations, mountedFrom({{1, range(0, 5)}}));
  std::vector<std::tuple<Step::Kind, int, int>> moves;
  for (const auto &mutation : mutations) {
    moves.push_back({mutation.step.kind, mutation.step.child, mutation.step.index});
  }
  XCTAssertTrue((moves == std::vector<std::tuple<Step::Kind, int, int>>{
                             {Step::Remove, 4, 4}, {Step::Remove, 0, 0}, {Step::Insert, 4, 0}, {Step::Insert, 0, 4}}));
}

- (void)testMountsAParentsRemovalsWhereItsFirstWas
{
  // 4 is removed for good and deleted between the removals of 2 and 1, which swap.
  std::vector<Step> steps{
      removal(1, 4, 4), destroy(4), removal(1, 2, 2), removal(1, 1, 1),
      insertion(1, 2, 1), insertion(1, 1, 2),
  };
  XCTAssertFalse(NgNativePlanMoves(steps, mountedFrom({{1, range(0, 6)}})).empty());
  Mounted mounted = [self mount:steps on:{{1, range(0, 6)}}];
  XCTAssertTrue((mounted.children[1] == std::vector<int>{0, 2, 1, 3, 5}));
  // The delete of 4 still runs after its removal.
  XCTAssertLessThan(mounted.ranAt[0], mounted.ranAt[1]);
}

- (void)testPlansAChildMovedToTheEnd
{
  std::vector<Step> steps{removal(1, 3, 3), removal(1, 0, 0), insertion(1, 3, 0), insertion(1, 0, 5)};
  XCTAssertFalse(NgNativePlanMoves(steps, mountedFrom({{1, range(0, 6)}})).empty());
  Mounted mounted = [self mount:steps on:{{1, range(0, 6)}}];
  XCTAssertTrue((mounted.children[1] == std::vector<int>{3, 1, 2, 4, 5, 0}));
}

- (void)testLeavesAParentAloneWhereAChildIsInsertedTwice
{
  std::vector<Step> steps{removal(1, 2, 2), insertion(1, 2, 0), insertion(1, 2, 3)};
  XCTAssertTrue(NgNativePlanMoves(steps, mountedFrom({{1, range(0, 5)}})).empty());
}

- (void)testLeavesAParentAloneWhereAChildIsInsertedWhileThere
{
  // 1 moves, and 4 is inserted while it is still a child.
  std::vector<Step> steps{removal(1, 1, 1), insertion(1, 1, 3), insertion(1, 4, 0)};
  XCTAssertTrue(NgNativePlanMoves(steps, mountedFrom({{1, range(0, 5)}})).empty());
}

- (void)testMountsRandomTransactionsAsTheyWouldBe
{
  std::mt19937 random(2072);
  int planned = 0;
  for (int round = 0; round < 500; round++) {
    // Three parents; children shuffled within a parent, some moved to another parent, some
    // deleted and some new.
    Children before, after;
    int next = 1000;
    for (int parent = 1; parent <= 3; parent++) {
      int count = static_cast<int>(random() % 30);
      before[parent] = {};
      after[parent] = {};
      for (int i = 0; i < count; i++) {
        before[parent].push_back(parent * 100 + i);
      }
    }
    std::map<int, int> destination;
    for (auto &[parent, list] : before) {
      for (int child : list) {
        int roll = static_cast<int>(random() % 12);
        destination[child] = roll == 0 ? 0 : roll == 1 ? static_cast<int>(random() % 3) + 1 : parent;
      }
    }
    for (int parent = 1; parent <= 3; parent++) {
      for (int child : before[parent]) {
        if (destination[child] == parent) {
          after[parent].push_back(child);
        }
      }
      auto &list = after[parent];
      for (int swaps = static_cast<int>(random() % 4); swaps-- > 0 && list.size() > 1;) {
        std::swap(list[random() % list.size()], list[random() % list.size()]);
      }
    }
    std::vector<Step> creates, deletes;
    for (int parent = 1; parent <= 3; parent++) {
      for (int child : before[parent]) {
        if (destination[child] == 0) {
          deletes.push_back(destroy(child));
        } else if (destination[child] != parent) {
          auto &list = after[destination[child]];
          list.insert(list.begin() + random() % (list.size() + 1), child);
        }
      }
      if (random() % 2) {
        auto &list = after[parent];
        list.insert(list.begin() + random() % (list.size() + 1), next);
        creates.push_back(create(next++));
      }
    }
    // React Native's order: updates, removals (last first), deletes, creates, insertions. Some
    // rounds update none of the children that moved.
    bool updateMoved = random() % 3 != 0;
    std::vector<Step> updates, removes, inserts;
    for (int parent = 1; parent <= 3; parent++) {
      differ(parent, before[parent], after[parent], updates, removes, inserts, updateMoved);
    }
    std::vector<Step> steps = updates;
    steps.insert(steps.end(), removes.begin(), removes.end());
    steps.insert(steps.end(), deletes.begin(), deletes.end());
    steps.insert(steps.end(), creates.begin(), creates.end());
    steps.insert(steps.end(), inserts.begin(), inserts.end());
    Mounted sent = mountAsSent(before, steps);
    XCTAssertTrue(sent.valid && sent.children == after, @"round %d: the differ above is wrong", round);
    planned += NgNativePlanMoves(steps, mountedFrom(before)).empty() ? 0 : 1;
    Mounted mounted = mountAsPlanned(before, steps);
    XCTAssertTrue(mounted.valid, @"round %d: the planned steps do not mount", round);
    XCTAssertTrue(mounted.children == after, @"round %d: the plan ends with other children", round);
    XCTAssertLessThanOrEqual(mounted.removes + mounted.inserts, sent.removes + sent.inserts);
    // What NgNativeMountedChildren knows after the planned steps is what they mounted.
    auto known = mountedFrom(before);
    for (const auto &step : mounted.steps) {
      known.mount(step);
    }
    for (const auto &[parent, list] : after) {
      XCTAssertTrue(known.childrenOf(parent) != nullptr && *known.childrenOf(parent) == list, @"round %d", round);
    }
  }
  // Enough of them planned to mean something.
  XCTAssertGreaterThan(planned, 200);
}

@end

@interface NgNativeMountingHooksVersionTests : XCTestCase
@end

@implementation NgNativeMountingHooksVersionTests

- (void)testFitsOnlyTheReactNativeReleasesChecked
{
  XCTAssertTrue(NgNativeMountingHooksFit(@{@"major" : @0, @"minor" : @88, @"patch" : @0, @"prerelease" : [NSNull null]}));
  XCTAssertTrue(NgNativeMountingHooksFit(@{@"major" : @0, @"minor" : @88, @"patch" : @3, @"prerelease" : @"rc.1"}));
  XCTAssertFalse(NgNativeMountingHooksFit(@{@"major" : @0, @"minor" : @87, @"patch" : @0}));
  XCTAssertFalse(NgNativeMountingHooksFit(@{@"major" : @0, @"minor" : @89, @"patch" : @0}));
  XCTAssertFalse(NgNativeMountingHooksFit(@{@"major" : @1, @"minor" : @88, @"patch" : @0}));
}

- (void)testFitsNoVersionItCannotRead
{
  XCTAssertFalse(NgNativeMountingHooksFit(nil));
  XCTAssertFalse(NgNativeMountingHooksFit(@{}));
  XCTAssertFalse(NgNativeMountingHooksFit(@{@"major" : @0}));
  XCTAssertFalse(NgNativeMountingHooksFit(@{@"major" : @"0", @"minor" : @"88"}));
}

@end
