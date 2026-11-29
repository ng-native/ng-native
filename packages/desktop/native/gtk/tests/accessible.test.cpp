// A view's accessibility through GTK's own: the role GTK makes its widget with, and the label,
// description, level and states it updates as the props change. GTK fixes a role for good, so a
// view whose role changes gets a new widget.
#include "mounted-views.h"

#include "../focus.h"

#include "../accessible.h"
#include "../accessible-text.h"
#include "../text-field.h"

#include "ngn/native-controls.h"

#include <doctest/doctest.h>

#include <react/renderer/components/text/ParagraphState.h>
#include <react/renderer/core/ConcreteState.h>

using namespace facebook::react;
using folly::dynamic;
using ngn::testing::desktopViewProps;
using ngn::testing::MountedViews;
using ngn::testing::reddish;
using ngn::testing::textInputProps;

namespace {

GtkAccessibleRole roleOf(GtkWidget *widget) {
  return gtk_accessible_get_accessible_role(GTK_ACCESSIBLE(widget));
}

// A Paragraph's state, showing `text`.
State::Shared paragraphState(const std::string &text) {
  ParagraphState data;
  TextAttributes attributes;
  attributes.fontSize = 14;
  data.attributedString.appendFragment({.string = text, .textAttributes = attributes, .parentShadowView = {}});
  return std::make_shared<ConcreteState<ParagraphState>>(
      std::make_shared<const ParagraphState>(std::move(data)), ShadowNodeFamily::Weak());
}

bool hasProperty(GtkWidget *widget, GtkAccessibleProperty property, const char *value) {
  char *error = gtk_test_accessible_check_property(GTK_ACCESSIBLE(widget), property, value);
  bool ok = error == nullptr;
  if (!ok) {
    MESSAGE(std::string(error));
    g_free(error);
  }
  return ok;
}

} // namespace

TEST_CASE("a view is made with GTK's role for its accessibility role, and a plain one is read through") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  views.add(MountedViews::shadow(2, "View", desktopViewProps(dynamic::object("accessibilityRole", "button")("accessible", true)), {{0, 0}, {50, 20}}));
  views.add(MountedViews::shadow(3, "View", desktopViewProps(dynamic::object("role", "heading")("accessible", true)), {{0, 30}, {50, 20}}));
  views.add(MountedViews::shadow(4, "View", desktopViewProps(dynamic::object()), {{0, 60}, {50, 20}}));
  views.add(MountedViews::shadow(5, "View", desktopViewProps(dynamic::object("role", "checkbox")("accessible", true)), {{0, 90}, {50, 20}}));
  CHECK(gtk_accessible_get_accessible_role(GTK_ACCESSIBLE(views.view(2))) == GTK_ACCESSIBLE_ROLE_BUTTON);
  CHECK(gtk_accessible_get_accessible_role(GTK_ACCESSIBLE(views.view(3))) == GTK_ACCESSIBLE_ROLE_HEADING);
  CHECK(gtk_accessible_get_accessible_role(GTK_ACCESSIBLE(views.view(4))) == GTK_ACCESSIBLE_ROLE_GENERIC);
  CHECK(gtk_accessible_get_accessible_role(GTK_ACCESSIBLE(views.view(5))) == GTK_ACCESSIBLE_ROLE_CHECKBOX);
}

TEST_CASE("a view's label and hint follow its props, and go when the props drop them") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  auto button = MountedViews::shadow(
      2, "View", desktopViewProps(dynamic::object("accessibilityRole", "button")("accessible", true)("accessibilityLabel", "Save")("accessibilityHint", "Saves the note")),
      {{0, 0}, {50, 20}});
  views.add(button);
  CHECK(hasProperty(views.view(2), GTK_ACCESSIBLE_PROPERTY_LABEL, "Save"));
  CHECK(hasProperty(views.view(2), GTK_ACCESSIBLE_PROPERTY_DESCRIPTION, "Saves the note"));

  views.update(button, desktopViewProps(dynamic::object("accessibilityRole", "button")("accessible", true)("accessibilityLabel", "Save as")));
  CHECK(hasProperty(views.view(2), GTK_ACCESSIBLE_PROPERTY_LABEL, "Save as"));
  CHECK_FALSE(gtk_test_accessible_has_property(GTK_ACCESSIBLE(views.view(2)), GTK_ACCESSIBLE_PROPERTY_DESCRIPTION));
}

TEST_CASE("a view's tooltip is GTK's, describes a view with no hint, and never takes a hint's place") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  auto tip = [&](Tag tag) {
    const char *words = gtk_widget_get_tooltip_text(views.view(tag));
    return std::string(words ? words : "(none)");
  };
  // A button's props with `more` beside them.
  auto with = [](dynamic more) {
    dynamic props = dynamic::object("accessibilityRole", "button")("accessible", true)("accessibilityLabel", "Sidebar");
    props.update(more);
    return props;
  };

  // With a hint: the tooltip shows, and the hint stays the description as the tooltip comes, changes and goes.
  auto hinted = MountedViews::shadow(2, "View", desktopViewProps(with(dynamic::object("accessibilityHint", "Shows or hides it")("tooltip", "Hide the sidebar"))), {{0, 0}, {50, 20}});
  views.add(hinted);
  CHECK(tip(2) == "Hide the sidebar");
  CHECK(hasProperty(views.view(2), GTK_ACCESSIBLE_PROPERTY_DESCRIPTION, "Shows or hides it"));
  views.update(hinted, desktopViewProps(with(dynamic::object("accessibilityHint", "Shows or hides it")("tabIndex", 0))));
  CHECK(tip(2) == "(none)");
  CHECK(hasProperty(views.view(2), GTK_ACCESSIBLE_PROPERTY_DESCRIPTION, "Shows or hides it"));

  // With none: the tooltip is the description, and both go together.
  auto plain = MountedViews::shadow(3, "View", desktopViewProps(with(dynamic::object("tooltip", "Refresh all"))), {{0, 30}, {50, 20}});
  views.add(plain);
  CHECK(tip(3) == "Refresh all");
  CHECK(hasProperty(views.view(3), GTK_ACCESSIBLE_PROPERTY_DESCRIPTION, "Refresh all"));
  views.update(plain, desktopViewProps(with(dynamic::object())));
  CHECK(tip(3) == "(none)");
  CHECK_FALSE(gtk_test_accessible_has_property(GTK_ACCESSIBLE(views.view(3)), GTK_ACCESSIBLE_PROPERTY_DESCRIPTION));
}

TEST_CASE("a view keeps its tooltip when a new role trades its widget for another") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  auto view = MountedViews::shadow(2, "View", desktopViewProps(dynamic::object("accessibilityRole", "button")("accessible", true)("tooltip", "Hide the sidebar")), {{0, 0}, {50, 20}});
  views.add(view);
  GtkWidget *before = views.view(2);
  views.update(view, desktopViewProps(dynamic::object("accessibilityRole", "link")("accessible", true)("tooltip", "Hide the sidebar")));
  REQUIRE(views.view(2) != before);
  CHECK(std::string(gtk_widget_get_tooltip_text(views.view(2))) == "Hide the sidebar");
}

TEST_CASE("a heading's level and a checkbox's checked and disabled states reach GTK") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  views.add(MountedViews::shadow(2, "View", desktopViewProps(dynamic::object("role", "heading")("accessible", true)("accessibilityLevel", 2)), {{0, 0}, {50, 20}}));
  char *level = gtk_test_accessible_check_property(GTK_ACCESSIBLE(views.view(2)), GTK_ACCESSIBLE_PROPERTY_LEVEL, 2);
  CHECK(level == nullptr);
  g_free(level);

  auto box = MountedViews::shadow(
      3, "View", desktopViewProps(dynamic::object("role", "checkbox")("accessible", true)("accessibilityState", dynamic::object("checked", true)("disabled", true))),
      {{0, 30}, {50, 20}});
  views.add(box);
  CHECK(gtk_test_accessible_has_state(GTK_ACCESSIBLE(views.view(3)), GTK_ACCESSIBLE_STATE_CHECKED));
  char *error = gtk_test_accessible_check_state(GTK_ACCESSIBLE(views.view(3)), GTK_ACCESSIBLE_STATE_CHECKED, GTK_ACCESSIBLE_TRISTATE_TRUE);
  CHECK(error == nullptr);
  g_free(error);
  error = gtk_test_accessible_check_state(GTK_ACCESSIBLE(views.view(3)), GTK_ACCESSIBLE_STATE_DISABLED, TRUE);
  CHECK(error == nullptr);
  g_free(error);

  // Not checkable any more: the state goes.
  views.update(box, desktopViewProps(dynamic::object("role", "checkbox")("accessible", true)));
  CHECK_FALSE(gtk_test_accessible_has_state(GTK_ACCESSIBLE(views.view(3)), GTK_ACCESSIBLE_STATE_CHECKED));
}

TEST_CASE("each ARIA role reaches GTK by its own name, and a landmark keeps its specific role") {
  CHECK(ngn::gtk::gtkRole(ngn::AriaRole::Main) == GTK_ACCESSIBLE_ROLE_MAIN);
  CHECK(ngn::gtk::gtkRole(ngn::AriaRole::Navigation) == GTK_ACCESSIBLE_ROLE_NAVIGATION);
  CHECK(ngn::gtk::gtkRole(ngn::AriaRole::Table) == GTK_ACCESSIBLE_ROLE_TABLE);
  CHECK(ngn::gtk::gtkRole(ngn::AriaRole::Grid) == GTK_ACCESSIBLE_ROLE_GRID);
  CHECK(ngn::gtk::gtkRole(ngn::AriaRole::ToggleButton) == GTK_ACCESSIBLE_ROLE_TOGGLE_BUTTON);
  CHECK(ngn::gtk::gtkRole(ngn::AriaRole::MenuItemRadio) == GTK_ACCESSIBLE_ROLE_MENU_ITEM_RADIO);
  CHECK(ngn::gtk::gtkRole(ngn::AriaRole::None) == GTK_ACCESSIBLE_ROLE_NONE);
  // Past the GTK the host builds against.
  CHECK(ngn::gtk::gtkRole(ngn::AriaRole::Article) == GTK_ACCESSIBLE_ROLE_GROUP);

  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  views.add(MountedViews::shadow(2, "View", desktopViewProps(dynamic::object("role", "main")("accessibilityLabel", "Inbox")), {{0, 0}, {50, 20}}));
  views.add(MountedViews::shadow(3, "View", desktopViewProps(dynamic::object("role", "complementary")), {{0, 30}, {50, 20}}));
  views.add(MountedViews::shadow(4, "View", desktopViewProps(dynamic::object("accessibilityRole", "togglebutton")), {{0, 60}, {50, 20}}));
  CHECK(roleOf(views.view(2)) == GTK_ACCESSIBLE_ROLE_MAIN);
  CHECK(roleOf(views.view(3)) == GTK_ACCESSIBLE_ROLE_REGION);
  CHECK(roleOf(views.view(4)) == GTK_ACCESSIBLE_ROLE_TOGGLE_BUTTON);
}

TEST_CASE("a view whose role changes gets a widget in the new role, in its place, with its children") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  auto card = MountedViews::shadow(2, "View", desktopViewProps(dynamic::object("role", "button")("accessibilityLabel", "Open")), {{10, 10}, {100, 100}});
  views.add(card);
  views.add(MountedViews::shadow(3, "View", desktopViewProps(dynamic::object("backgroundColor", 0xffff0000)), {{0, 0}, {40, 40}}), 2);
  views.add(MountedViews::shadow(4, "View", desktopViewProps(dynamic::object()), {{50, 50}, {40, 40}}), 2);
  views.add(MountedViews::shadow(5, "View", desktopViewProps(dynamic::object()), {{0, 150}, {40, 40}}));
  GtkWidget *before = views.view(2);
  g_object_ref(before);
  CHECK(roleOf(before) == GTK_ACCESSIBLE_ROLE_BUTTON);

  // Only the label changes: the same widget.
  views.update(card, desktopViewProps(dynamic::object("role", "button")("accessibilityLabel", "Open card")));
  CHECK(views.view(2) == before);

  views.update(card, desktopViewProps(dynamic::object("role", "heading")("accessibilityLabel", "Card")("accessibilityLevel", 3)));
  GtkWidget *after = views.view(2);
  CHECK(after != before);
  CHECK(roleOf(after) == GTK_ACCESSIBLE_ROLE_HEADING);
  char *level = gtk_test_accessible_check_property(GTK_ACCESSIBLE(after), GTK_ACCESSIBLE_PROPERTY_LEVEL, 3);
  CHECK(level == nullptr);
  g_free(level);
  // The old widget is out of the tree and holds nothing.
  CHECK(gtk_widget_get_parent(before) == nullptr);
  CHECK(gtk_widget_get_first_child(before) == nullptr);
  g_object_unref(before);
  // Where the old one was, before its sibling, with its children in their order, drawn at their
  // frames.
  CHECK(gtk_widget_get_parent(after) == views.view(MountedViews::kSurface));
  CHECK(gtk_widget_get_next_sibling(after) == views.view(5));
  CHECK(gtk_widget_get_first_child(after) == views.view(3));
  CHECK(gtk_widget_get_next_sibling(views.view(3)) == views.view(4));
  CHECK(ngn::gtk::viewData(after)->tag == 2);
  CHECK(reddish(views.pixel(20, 20)));
}

TEST_CASE("a view whose role changes keeps the focus, in itself or in a field inside it") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  auto group = MountedViews::shadow(2, "View", desktopViewProps(dynamic::object("role", "group")), {{0, 0}, {180, 100}});
  views.add(group);
  views.add(MountedViews::shadow(3, "TextInput", textInputProps(dynamic::object()), {{10, 10}, {150, 40}}), 2);
  GtkWidget *text = ngn::gtk::viewData(views.view(3))->field->text;
  REQUIRE(gtk_widget_grab_focus(text));
  views.update(group, desktopViewProps(dynamic::object("role", "form")));
  CHECK(roleOf(views.view(2)) == GTK_ACCESSIBLE_ROLE_FORM);
  CHECK(gtk_root_get_focus(gtk_widget_get_root(text)) == text);
  CHECK(gtk_widget_is_ancestor(text, views.view(2)));
  // The field still hears the user.
  CHECK(ngn::gtk::viewData(views.view(3))->field->view == ngn::gtk::viewData(views.view(3)));

  ngn::gtk::trackFocus(GTK_WINDOW(views.window));
  views.update(group, desktopViewProps(dynamic::object("role", "form")("focusable", true)));
  REQUIRE(gtk_widget_grab_focus(views.view(2)));
  views.update(group, desktopViewProps(dynamic::object("role", "region")("focusable", true)));
  CHECK(roleOf(views.view(2)) == GTK_ACCESSIBLE_ROLE_REGION);
  CHECK(gtk_widget_get_focusable(views.view(2)));
  CHECK(gtk_root_get_focus(gtk_widget_get_root(views.view(2))) == views.view(2));
  // Its focus ring moves with it.
  CHECK(gtk_widget_has_css_class(views.view(2), "ngn-focused"));
}

TEST_CASE("a view whose role changes leaves a focused field's caret where it was, selecting nothing") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  auto group = MountedViews::shadow(2, "View", desktopViewProps(dynamic::object("role", "group")), {{0, 0}, {180, 100}});
  views.add(group);
  views.add(MountedViews::shadow(3, "TextInput", textInputProps(dynamic::object("text", "draft")), {{10, 10}, {150, 40}}), 2);
  GtkWidget *text = ngn::gtk::viewData(views.view(3))->field->text;
  REQUIRE(gtk_text_grab_focus_without_selecting(GTK_TEXT(text)));
  gtk_editable_set_position(GTK_EDITABLE(text), 2);
  views.update(group, desktopViewProps(dynamic::object("role", "form")));
  REQUIRE(gtk_root_get_focus(gtk_widget_get_root(text)) == text);
  int start = 0, end = 0;
  CHECK_FALSE(gtk_editable_get_selection_bounds(GTK_EDITABLE(text), &start, &end));
  CHECK(gtk_editable_get_position(GTK_EDITABLE(text)) == 2);
}

TEST_CASE("a view whose role changes keeps a covered child hidden, and the others shown") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  auto stack = MountedViews::shadow(2, "View", desktopViewProps(dynamic::object("role", "group")), {{0, 0}, {100, 100}});
  views.add(stack);
  views.add(MountedViews::shadow(3, "View", desktopViewProps(dynamic::object()), {{0, 0}, {100, 100}}), 2);
  views.add(MountedViews::shadow(4, "View", desktopViewProps(dynamic::object()), {{0, 0}, {100, 100}}), 2);
  views.backend->setCovered(MountedViews::kSurface, 3, true);
  REQUIRE_FALSE(gtk_widget_get_child_visible(views.view(3)));
  views.update(stack, desktopViewProps(dynamic::object("role", "region")));
  CHECK(roleOf(views.view(2)) == GTK_ACCESSIBLE_ROLE_REGION);
  CHECK_FALSE(gtk_widget_get_child_visible(views.view(3)));
  CHECK(gtk_widget_get_child_visible(views.view(4)));
}

TEST_CASE("a paragraph that stops saying anything is read through, and is static text again when it does") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  auto paragraph = MountedViews::shadow(2, "Paragraph", desktopViewProps(dynamic::object()), {{0, 0}, {150, 20}});
  paragraph.state = paragraphState("Saved");
  views.add(paragraph);
  CHECK(roleOf(views.view(2)) == GTK_ACCESSIBLE_ROLE_LABEL);
  // Named by its text, which is what Orca speaks.
  CHECK(hasProperty(views.view(2), GTK_ACCESSIBLE_PROPERTY_LABEL, "Saved"));
  CHECK_FALSE(gtk_test_accessible_has_property(GTK_ACCESSIBLE(views.view(2)), GTK_ACCESSIBLE_PROPERTY_VALUE_TEXT));

  auto setText = [&](const std::string &text) {
    auto current = views.mounting->tree().find(2)->view;
    auto next = current;
    next.state = paragraphState(text);
    views.mount({ShadowViewMutation::UpdateMutation(current, next, MountedViews::kSurface)});
  };
  setText("");
  CHECK(roleOf(views.view(2)) == GTK_ACCESSIBLE_ROLE_GENERIC);
  setText("Saved again");
  CHECK(roleOf(views.view(2)) == GTK_ACCESSIBLE_ROLE_LABEL);
  CHECK(hasProperty(views.view(2), GTK_ACCESSIBLE_PROPERTY_LABEL, "Saved again"));
}

TEST_CASE("a text input's wrapper is generic, its field the text box with the label") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  auto field = MountedViews::shadow(2, "TextInput", textInputProps(dynamic::object("accessibilityLabel", "Title")), {{10, 10}, {150, 40}});
  views.add(field);
  GtkWidget *text = ngn::gtk::viewData(views.view(2))->field->text;
  CHECK(roleOf(views.view(2)) == GTK_ACCESSIBLE_ROLE_GENERIC);
  CHECK_FALSE(gtk_test_accessible_has_property(GTK_ACCESSIBLE(views.view(2)), GTK_ACCESSIBLE_PROPERTY_LABEL));
  CHECK(hasProperty(text, GTK_ACCESSIBLE_PROPERTY_LABEL, "Title"));
  // And it follows the props.
  views.update(field, textInputProps(dynamic::object("accessibilityLabel", "Name")));
  CHECK(hasProperty(text, GTK_ACCESSIBLE_PROPERTY_LABEL, "Name"));
}

TEST_CASE("a text input's field is required and invalid as its props say, and stops being so when they drop it") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  auto field = MountedViews::shadow(
      2, "TextInput", textInputProps(dynamic::object("accessibilityRequired", true)("accessibilityInvalid", true)), {{10, 10}, {150, 40}});
  views.add(field);
  GtkWidget *text = ngn::gtk::viewData(views.view(2))->field->text;
  char *error = gtk_test_accessible_check_property(GTK_ACCESSIBLE(text), GTK_ACCESSIBLE_PROPERTY_REQUIRED, TRUE);
  CHECK(error == nullptr);
  g_free(error);
  error = gtk_test_accessible_check_state(GTK_ACCESSIBLE(text), GTK_ACCESSIBLE_STATE_INVALID, GTK_ACCESSIBLE_INVALID_TRUE);
  CHECK(error == nullptr);
  g_free(error);

  views.update(field, textInputProps(dynamic::object()));
  CHECK_FALSE(gtk_test_accessible_has_property(GTK_ACCESSIBLE(text), GTK_ACCESSIBLE_PROPERTY_REQUIRED));
  CHECK_FALSE(gtk_test_accessible_has_state(GTK_ACCESSIBLE(text), GTK_ACCESSIBLE_STATE_INVALID));
}

TEST_CASE("an item's place in its set and a grid's counts reach GTK as relations, and go when the props drop them") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  auto item = MountedViews::shadow(
      2, "View", desktopViewProps(dynamic::object("role", "listitem")("accessibilityPosInSet", 3)("accessibilitySetSize", 10)), {{0, 0}, {50, 20}});
  auto grid = MountedViews::shadow(
      3, "View", desktopViewProps(dynamic::object("role", "grid")("accessibilityRowCount", 50)("accessibilityColumnCount", 4)), {{0, 30}, {50, 20}});
  views.add(item);
  views.add(grid);
  auto relation = [](GtkWidget *widget, GtkAccessibleRelation relation, int value) {
    char *error = gtk_test_accessible_check_relation(GTK_ACCESSIBLE(widget), relation, value);
    bool ok = error == nullptr;
    if (!ok) {
      MESSAGE(std::string(error));
    }
    g_free(error);
    return ok;
  };
  CHECK(relation(views.view(2), GTK_ACCESSIBLE_RELATION_POS_IN_SET, 3));
  CHECK(relation(views.view(2), GTK_ACCESSIBLE_RELATION_SET_SIZE, 10));
  CHECK(relation(views.view(3), GTK_ACCESSIBLE_RELATION_ROW_COUNT, 50));
  CHECK(relation(views.view(3), GTK_ACCESSIBLE_RELATION_COL_COUNT, 4));
  CHECK_FALSE(gtk_test_accessible_has_relation(GTK_ACCESSIBLE(views.view(3)), GTK_ACCESSIBLE_RELATION_POS_IN_SET));

  views.update(item, desktopViewProps(dynamic::object("role", "listitem")));
  CHECK_FALSE(gtk_test_accessible_has_relation(GTK_ACCESSIBLE(views.view(2)), GTK_ACCESSIBLE_RELATION_POS_IN_SET));
  CHECK_FALSE(gtk_test_accessible_has_relation(GTK_ACCESSIBLE(views.view(2)), GTK_ACCESSIBLE_RELATION_SET_SIZE));
}

TEST_CASE("a paragraph is read by word and line through GtkAccessibleText on GTK 4.14 and later, and by its name below") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  // Narrow enough that "Hello world." and "Bye now" take a line each.
  auto paragraph = MountedViews::shadow(2, "Paragraph", desktopViewProps(dynamic::object()), {{0, 0}, {60, 60}});
  paragraph.state = paragraphState("Hello world. Bye now");
  views.add(paragraph);
  views.add(MountedViews::shadow(3, "View", desktopViewProps(dynamic::object()), {{0, 70}, {60, 20}}));
  GType text = ngn::gtk::accessibleTextType();
  CHECK((text != 0) == (gtk_get_minor_version() >= 14));
  // Styled as any view is: the focus ring's selector names it.
  CHECK(std::string(gtk_widget_get_css_name(views.view(2))) == "ngn-view");
  // A plain view says no text.
  CHECK_FALSE((text && G_TYPE_CHECK_INSTANCE_TYPE(views.view(3), text)));
  if (!text) {
    CHECK(hasProperty(views.view(2), GTK_ACCESSIBLE_PROPERTY_LABEL, "Hello world. Bye now"));
    return;
  }
  REQUIRE(G_TYPE_CHECK_INSTANCE_TYPE(views.view(2), text));
  auto *iface = static_cast<ngn::gtk::AccessibleTextInterface *>(g_type_interface_peek(G_OBJECT_GET_CLASS(views.view(2)), text));
  auto at = [&](unsigned int offset, int granularity) {
    unsigned int start = 0, end = 0;
    GBytes *bytes = iface->get_contents_at(GTK_ACCESSIBLE(views.view(2)), offset, granularity, &start, &end);
    std::string said = static_cast<const char *>(g_bytes_get_data(bytes, nullptr));
    g_bytes_unref(bytes);
    return said;
  };
  constexpr int word = 1, line = 3;
  CHECK(at(2, word) == "Hello ");
  CHECK(at(7, word) == "world. ");
  CHECK(at(14, line) == "Bye now");
  GBytes *all = iface->get_contents(GTK_ACCESSIBLE(views.view(2)), 0, G_MAXUINT);
  CHECK(std::string(static_cast<const char *>(g_bytes_get_data(all, nullptr))) == "Hello world. Bye now");
  g_bytes_unref(all);

  // Emptied, its role changes and GTK gives it a new widget, which still reads as text: the new text
  // once it says something again.
  auto setText = [&](const std::string &said) {
    auto current = views.mounting->tree().find(2)->view;
    auto next = current;
    next.state = paragraphState(said);
    views.mount({ShadowViewMutation::UpdateMutation(current, next, MountedViews::kSurface)});
  };
  setText("");
  setText("Saved");
  CHECK(G_TYPE_CHECK_INSTANCE_TYPE(views.view(2), text));
  CHECK(at(0, word) == "Saved");
}

TEST_CASE("a paragraph's text attributes are empty, NULL-terminated arrays, as GTK 4.14's AT-SPI handler indexes them") {
  ngn::gtk::AccessibleTextInterface iface{};
  ngn::gtk::fillAccessibleTextInterface(&iface);
  REQUIRE(iface.get_attributes);
  REQUIRE(iface.get_default_attributes);
  char **names = nullptr, **values = nullptr;
  iface.get_default_attributes(nullptr, &names, &values);
  REQUIRE((names && values));
  CHECK(names[0] == nullptr);
  CHECK(values[0] == nullptr);
  g_strfreev(names);
  g_strfreev(values);
  gsize count = 7;
  gpointer ranges = nullptr;
  names = values = nullptr;
  CHECK_FALSE(iface.get_attributes(nullptr, 0, &count, &ranges, &names, &values));
  CHECK(count == 0);
  REQUIRE((names && values));
  CHECK(names[0] == nullptr);
  g_strfreev(names);
  g_strfreev(values);
}

namespace {

struct TextChange {
  int change;
  unsigned int end;
  std::string textThen;
};
std::vector<TextChange> g_textChanges;

void recordTextChange(GtkAccessible *self, int change, unsigned int, unsigned int end) {
  ngn::gtk::ViewData *d = ngn::gtk::viewData(GTK_WIDGET(self));
  g_textChanges.push_back({change, end, d && d->state ? ngn::paragraphText(d->state) : ""});
}

} // namespace

TEST_CASE("a paragraph's old text is removed before its state changes and the new text inserted after") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  auto paragraph = MountedViews::shadow(2, "Paragraph", desktopViewProps(dynamic::object()), {{0, 0}, {150, 20}});
  paragraph.state = paragraphState("alpha");
  views.add(paragraph);
  g_textChanges.clear();
  ngn::gtk::setAccessibleTextUpdate(recordTextChange);
  try {
    auto current = views.mounting->tree().find(2)->view;
    auto next = current;
    next.state = paragraphState("beta");
    views.mount({ShadowViewMutation::UpdateMutation(current, next, MountedViews::kSurface)});
    // The same text again says nothing.
    current = next;
    views.mount({ShadowViewMutation::UpdateMutation(current, next, MountedViews::kSurface)});
  } catch (...) {
    ngn::gtk::setAccessibleTextUpdate(nullptr);
    throw;
  }
  ngn::gtk::setAccessibleTextUpdate(nullptr);
  REQUIRE(g_textChanges.size() == 2);
  // GtkAccessibleTextContentChange: INSERT is 0, REMOVE 1.
  CHECK(g_textChanges[0].change == 1);
  CHECK(g_textChanges[0].end == 5);
  CHECK(g_textChanges[0].textThen == "alpha");
  CHECK(g_textChanges[1].change == 0);
  CHECK(g_textChanges[1].end == 4);
  CHECK(g_textChanges[1].textThen == "beta");
}

TEST_CASE("a view's press is an accessible action a screen reader invokes, enabled while the view offers it") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  std::vector<std::pair<SurfaceId, Tag>> pressed;
  views.backend->hooks.activate = [&pressed](SurfaceId surface, Tag tag) {
    pressed.emplace_back(surface, tag);
    return true;
  };
  auto button = MountedViews::shadow(2, "View", desktopViewProps(dynamic::object("role", "button")("accessible", true)("accessibilityLabel", "Save")), {{0, 0}, {50, 20}});
  views.add(button);
  views.add(MountedViews::shadow(3, "View", desktopViewProps(dynamic::object()), {{0, 30}, {50, 20}}));
  // A button with no handler of its own is clicked, as Space on it is.
  CHECK(gtk_widget_activate_action(views.view(2), "accessibility.press", nullptr));
  CHECK(pressed == std::vector<std::pair<SurfaceId, Tag>>{{MountedViews::kSurface, 2}});
  // A disabled action does nothing: the button has nothing to increment, and a plain view has no
  // actions at all.
  gtk_widget_activate_action(views.view(2), "accessibility.increment", nullptr);
  CHECK_FALSE(gtk_widget_activate_action(views.view(3), "accessibility.press", nullptr));
  CHECK(pressed.size() == 1);

  // Disabled: the press goes, and comes back when it is enabled.
  views.update(button, desktopViewProps(dynamic::object("role", "button")("accessible", true)("accessibilityLabel", "Save")("accessibilityState", dynamic::object("disabled", true))));
  gtk_widget_activate_action(views.view(2), "accessibility.press", nullptr);
  CHECK(pressed.size() == 1);
  views.update(button, desktopViewProps(dynamic::object("role", "button")("accessible", true)("accessibilityLabel", "Save")));
  CHECK(gtk_widget_activate_action(views.view(2), "accessibility.press", nullptr));
  CHECK(pressed.size() == 2);
  pressed.pop_back();

  // No longer an element: the press goes.
  views.update(button, desktopViewProps(dynamic::object("accessibilityElementsHidden", true)));
  gtk_widget_activate_action(views.view(2), "accessibility.press", nullptr);
  CHECK(pressed.size() == 1);
}

TEST_CASE("a view's declared actions are accessible actions named for them, which reach the app while it listens") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  auto actions = dynamic::array(dynamic::object("name", "archive")("label", "Archive"), dynamic::object("name", "mark read")("label", "Mark read"));
  auto props = [&actions](bool listening) {
    return desktopViewProps(dynamic::object("accessible", true)("accessibilityLabel", "Ada, Lunch")("accessibilityActions", actions)(
        "onAccessibilityAction", listening));
  };
  auto row = MountedViews::shadow(2, "View", props(true), {{0, 0}, {50, 20}});
  views.add(row);
  ngn::testing::SentEvents<ViewEventEmitter> sent(*ngn::gtk::viewData(views.view(2)));
  // Each under the widget's `custom` actions, where AT-SPI lists them, its name made a GAction's.
  CHECK(gtk_widget_activate_action(views.view(2), "custom.archive", nullptr));
  CHECK(gtk_widget_activate_action(views.view(2), "custom.mark-read", nullptr));
  CHECK(sent.count("topAccessibilityAction") == 2);

  // An action the app takes away goes.
  actions = dynamic::array(dynamic::object("name", "mark read")("label", "Mark read"));
  views.update(row, props(true));
  CHECK_FALSE(gtk_widget_activate_action(views.view(2), "custom.archive", nullptr));
  CHECK(gtk_widget_activate_action(views.view(2), "custom.mark-read", nullptr));
  CHECK(sent.count("topAccessibilityAction") == 3);
  // The app not listening hears nothing, as iOS sends an action only to a view that listens.
  views.update(row, props(false));
  gtk_widget_activate_action(views.view(2), "custom.mark-read", nullptr);
  CHECK(sent.count("topAccessibilityAction") == 3);
  // No longer an element: no actions.
  views.update(row, desktopViewProps(dynamic::object("accessibilityElementsHidden", true)("accessibilityActions", actions)));
  CHECK_FALSE(gtk_widget_activate_action(views.view(2), "custom.mark-read", nullptr));
  // Disabled: GTK checks the widget's sensitivity, not that state, so the actions go as the press does,
  // and come back when it is enabled.
  views.update(row, desktopViewProps(dynamic::object("accessible", true)("accessibilityLabel", "Ada, Lunch")("accessibilityActions", actions)(
                        "onAccessibilityAction", true)("accessibilityState", dynamic::object("disabled", true))));
  CHECK_FALSE(gtk_widget_activate_action(views.view(2), "custom.mark-read", nullptr));
  views.update(row, props(true));
  CHECK(gtk_widget_activate_action(views.view(2), "custom.mark-read", nullptr));
}

TEST_CASE("a declared action reaches its sink by the name the app gave it, however GTK had to name it") {
  REQUIRE(ngn::testing::gtkReady());
  CHECK(ngn::gtk::customActionNames({{"archive", "Archive"}, {"mark read", "Mark read"}, {"mark-read", "Mark read too"}, {"", "Nameless"}}) ==
        std::vector<std::pair<std::string, std::string>>{{"archive", "archive"}, {"mark-read", "mark read"}, {"mark-read-2", "mark-read"}, {"action", ""}});
  GtkWidget *widget = GTK_WIDGET(g_object_ref_sink(gtk_label_new("row")));
  std::vector<std::string> sent;
  ngn::AxInfo info{.element = true, .customActions = {{"mark read", "Mark read"}, {"mark-read", "Mark read too"}}};
  ngn::gtk::applyAccessibleActions(
      widget, info,
      {.perform = [](GtkWidget *, ngn::AxVerb) { return false; },
       .send =
           [&sent](GtkWidget *, const std::string &name) {
             sent.push_back(name);
             return true;
           }});
  CHECK(gtk_widget_activate_action(widget, "custom.mark-read-2", nullptr));
  CHECK(gtk_widget_activate_action(widget, "custom.mark-read", nullptr));
  CHECK(sent == std::vector<std::string>{"mark-read", "mark read"});
  g_object_unref(widget);
}

TEST_CASE("an announcement is said through the window on GTK 4.14 and later, and nothing is said below") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  bool said = ngn::gtk::announceOn(views.surface, {.text = "Saved", .priority = ngn::AnnouncementPriority::Medium});
  CHECK(said == (gtk_get_minor_version() >= 14));
  CHECK_FALSE(ngn::gtk::announceOn(views.surface, {.text = ""}));
}

TEST_CASE("a paragraph whose state alone changes its role keeps its opacity") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  auto paragraph = MountedViews::shadow(2, "Paragraph", desktopViewProps(dynamic::object("opacity", 0)), {{0, 0}, {150, 20}});
  paragraph.state = paragraphState("");
  views.add(paragraph);
  GtkWidget *before = views.view(2);
  CHECK(gtk_widget_get_opacity(before) == 0);
  // A state update only, with the same props: the new widget is made with GTK's opacity of 1.
  auto current = views.mounting->tree().find(2)->view;
  auto next = current;
  next.state = paragraphState("Hidden");
  views.mount({ShadowViewMutation::UpdateMutation(current, next, MountedViews::kSurface)});
  CHECK(views.view(2) != before);
  CHECK(gtk_widget_get_opacity(views.view(2)) == 0);
}

namespace {

// Whether `widget` has `relation` to exactly `target`.
bool relates(GtkWidget *widget, GtkAccessibleRelation relation, GtkWidget *target) {
  char *error = gtk_test_accessible_check_relation(GTK_ACCESSIBLE(widget), relation, target, nullptr);
  if (error) {
    MESSAGE(error);
  }
  bool ok = error == nullptr;
  g_free(error);
  return ok;
}

} // namespace

TEST_CASE("a field is labelled and described by the views its props name, and follows them as they go") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  views.add(MountedViews::shadow(2, "View", desktopViewProps(dynamic::object("nativeID", "name")("accessibilityLabel", "Name")), {{0, 0}, {100, 20}}));
  views.add(MountedViews::shadow(3, "View", desktopViewProps(dynamic::object("nativeID", "hint")("accessibilityLabel", "As on your passport")), {{0, 20}, {100, 20}}));
  auto field = MountedViews::shadow(4, "TextInput",
      textInputProps(dynamic::object("accessibilityLabelledBy", dynamic::array("name"))("accessibilityDescribedBy", dynamic::array("hint", "missing"))),
      {{0, 50}, {150, 40}});
  views.add(field);
  GtkWidget *text = ngn::gtk::viewData(views.view(4))->field->text;
  CHECK(relates(text, GTK_ACCESSIBLE_RELATION_LABELLED_BY, views.view(2)));
  CHECK(relates(text, GTK_ACCESSIBLE_RELATION_DESCRIBED_BY, views.view(3)));

  // The view named goes: the relation goes with it.
  auto hint = views.mounting->tree().find(3)->view;
  views.mount({ShadowViewMutation::RemoveMutation(MountedViews::kSurface, hint, 1), ShadowViewMutation::DeleteMutation(hint)});
  CHECK_FALSE(gtk_test_accessible_has_relation(GTK_ACCESSIBLE(text), GTK_ACCESSIBLE_RELATION_DESCRIBED_BY));
  CHECK(relates(text, GTK_ACCESSIBLE_RELATION_LABELLED_BY, views.view(2)));

  // The props stop naming it.
  views.update(field, textInputProps(dynamic::object()));
  CHECK_FALSE(gtk_test_accessible_has_relation(GTK_ACCESSIBLE(text), GTK_ACCESSIBLE_RELATION_LABELLED_BY));
}

TEST_CASE("a relation moves to the new widget of a view whose role changes, at either end") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  auto label = MountedViews::shadow(2, "View", desktopViewProps(dynamic::object("nativeID", "name")("accessibilityLabel", "Name")), {{0, 0}, {100, 20}});
  views.add(label);
  auto button = MountedViews::shadow(3, "View", desktopViewProps(dynamic::object("role", "button")("accessibilityLabelledBy", dynamic::array("name"))), {{0, 30}, {100, 20}});
  views.add(button);
  CHECK(relates(views.view(3), GTK_ACCESSIBLE_RELATION_LABELLED_BY, views.view(2)));

  // The view named becomes a heading: the button points at its new widget.
  GtkWidget *before = views.view(2);
  views.update(label, desktopViewProps(dynamic::object("nativeID", "name")("accessibilityLabel", "Name")("role", "heading")));
  REQUIRE(views.view(2) != before);
  CHECK(relates(views.view(3), GTK_ACCESSIBLE_RELATION_LABELLED_BY, views.view(2)));

  // The view naming it becomes a link: its new widget has the relation.
  before = views.view(3);
  views.update(button, desktopViewProps(dynamic::object("role", "link")("accessibilityLabelledBy", dynamic::array("name"))));
  REQUIRE(views.view(3) != before);
  CHECK(relates(views.view(3), GTK_ACCESSIBLE_RELATION_LABELLED_BY, views.view(2)));
}

TEST_CASE("a single-line field is a text box and a multiline one's editor is, where its scrolled window is only a group") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  // A GtkText has no accessible role of its own, which leaves its label nowhere to be heard.
  views.add(MountedViews::shadow(2, "TextInput", textInputProps(dynamic::object("accessibilityLabel", "Title")), {{10, 10}, {150, 40}}));
  GtkWidget *single = ngn::gtk::viewData(views.view(2))->field->text;
  CHECK(roleOf(single) == GTK_ACCESSIBLE_ROLE_TEXT_BOX);
  CHECK(hasProperty(single, GTK_ACCESSIBLE_PROPERTY_LABEL, "Title"));

  views.add(MountedViews::shadow(3, "TextInput", textInputProps(dynamic::object("multiline", true)("accessibilityLabel", "Notes")), {{10, 60}, {150, 80}}));
  const auto *multi = ngn::gtk::viewData(views.view(3))->field;
  REQUIRE(multi->scroll);
  CHECK(ngn::gtk::accessibleWidget(*ngn::gtk::viewData(views.view(3))) == multi->text);
  CHECK(roleOf(multi->text) == GTK_ACCESSIBLE_ROLE_TEXT_BOX);
  CHECK(hasProperty(multi->text, GTK_ACCESSIBLE_PROPERTY_LABEL, "Notes"));
  CHECK_FALSE(gtk_test_accessible_has_property(GTK_ACCESSIBLE(multi->scroll), GTK_ACCESSIBLE_PROPERTY_LABEL));

  // A relation is the editor's too.
  views.add(MountedViews::shadow(4, "View", desktopViewProps(dynamic::object("nativeID", "notes")("accessibilityLabel", "Notes")), {{0, 150}, {100, 20}}));
  views.update(MountedViews::shadow(3, "TextInput", nullptr, {}),
               textInputProps(dynamic::object("multiline", true)("accessibilityLabelledBy", dynamic::array("notes"))));
  CHECK(relates(multi->text, GTK_ACCESSIBLE_RELATION_LABELLED_BY, views.view(4)));
  CHECK_FALSE(gtk_test_accessible_has_relation(GTK_ACCESSIBLE(multi->scroll), GTK_ACCESSIBLE_RELATION_LABELLED_BY));
}

TEST_CASE("a relation of a native control is on the control that fills its view, not on the view") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views(false, 300, 200);
  views.add(MountedViews::shadow(2, "View", desktopViewProps(dynamic::object("nativeID", "name")("accessibilityLabel", "Notifications")), {{0, 0}, {100, 20}}));
  auto button = MountedViews::shadow(
      3, "NgNativeButton",
      ngn::testing::parsedProps<ngn::NativeButtonComponentDescriptor>(dynamic::object("title", "Go")("nativeID", "go")("accessibilityLabelledBy", dynamic::array("name"))),
      {{0, 30}, {100, 30}});
  views.add(button);
  GtkWidget *control = ngn::gtk::viewData(views.view(3))->control;
  REQUIRE(control);
  CHECK(relates(control, GTK_ACCESSIBLE_RELATION_LABELLED_BY, views.view(2)));
  CHECK_FALSE(gtk_test_accessible_has_relation(GTK_ACCESSIBLE(views.view(3)), GTK_ACCESSIBLE_RELATION_LABELLED_BY));
  // And a view pointing at the control points at it, not at its view.
  views.update(MountedViews::shadow(2, "View", nullptr, {}),
               desktopViewProps(dynamic::object("nativeID", "name")("accessibilityLabel", "Notifications")("accessibilityDescribedBy", dynamic::array("go"))));
  CHECK(relates(views.view(2), GTK_ACCESSIBLE_RELATION_DESCRIBED_BY, control));
}

TEST_CASE("a relation written in another order replaces the one GTK holds, which it would take for the same") {
  REQUIRE(ngn::testing::gtkReady());
  MountedViews views;
  views.add(MountedViews::shadow(2, "View", desktopViewProps(dynamic::object("nativeID", "a")), {{0, 0}, {100, 20}}));
  views.add(MountedViews::shadow(3, "View", desktopViewProps(dynamic::object("nativeID", "b")), {{0, 20}, {100, 20}}));
  auto field = MountedViews::shadow(4, "View", desktopViewProps(dynamic::object("accessibilityLabelledBy", dynamic::array("a", "b"))), {{0, 40}, {100, 20}});
  views.add(field);
  views.update(field, desktopViewProps(dynamic::object("accessibilityLabelledBy", dynamic::array("b", "a"))));
  // Both are still named. GTK's test backend cannot read their order back: the reset before the
  // update is the backend's, checked against GTK's comparison by membership.
  char *error = gtk_test_accessible_check_relation(GTK_ACCESSIBLE(views.view(4)), GTK_ACCESSIBLE_RELATION_LABELLED_BY, views.view(3), views.view(2), nullptr);
  CHECK(error == nullptr);
  g_free(error);
}
