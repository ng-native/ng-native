#include "gtk-backend.h"

#include "accessible.h"
#include "accessible-text.h"
#include "focus.h"
#include "image-view.h"
#include "menus.h"
#if NGN_WEBKIT
#include "system-access.h"
#include "web-view.h"

#include "ngn/library-glue.h"
#endif
#if NGN_GSTREAMER
#include "camera.h"
#include "video.h"
#endif
#include "native-controls.h"
#include "scroll-view.h"
#include "text-field.h"
#include "view-widget.h"
#include "window-scale.h"

#include "ngn/library-components.h"

#include <react/renderer/components/view/ViewProps.h>

#include <algorithm>
#include <utility>

namespace ngn::gtk {

namespace {

void applyViewProps(GtkWidget *widget, const ViewData &data) {
  if (auto props = std::dynamic_pointer_cast<const facebook::react::ViewProps>(data.props)) {
    gtk_widget_set_opacity(widget, props->opacity);
  }
}

// The parent places the view (its frame and transform); the view lays out its own children and
// draws itself again. The parent's allocation draws it again too, which a child's blend mode,
// drawn by the parent (view-widget.h), needs.
void relayout(GtkWidget *widget) {
  if (GtkWidget *parent = gtk_widget_get_parent(widget)) {
    gtk_widget_queue_allocate(parent);
  }
  gtk_widget_queue_allocate(widget);
  gtk_widget_queue_draw(widget);
}

} // namespace

GtkBackend::GtkBackend()
    : uiThread_(std::this_thread::get_id()),
      headers_(std::make_unique<Headers>(*this)),
      modals_(std::make_unique<Modals>(*this)),
      splitViews_(std::make_unique<SplitViews>(*this)) {}

GtkBackend::~GtkBackend() {
  // Each gives back the views it hosts before the views go.
  splitViews_.reset();
  modals_.reset();
  headers_.reset();
  for (auto &[surfaceId, surface] : surfaces_) {
    g_object_weak_unref(G_OBJECT(surface), surfaceGone, this);
  }
  for (auto &[tag, entry] : searchEntries_) {
    g_object_unref(entry);
  }
  {
    std::lock_guard lock(tasksMutex_);
    if (drainSource_ != 0) {
      g_source_remove(drainSource_);
      drainSource_ = 0;
    }
  }
  for (auto &[tag, widget] : views_) {
    if (gtk_widget_get_parent(widget)) {
      gtk_widget_unparent(widget);
    }
    g_object_unref(widget);
  }
}

void GtkBackend::addSurface(SurfaceId surfaceId, GtkWidget *surface) {
  removeSurface(surfaceId);
  surfaces_[surfaceId] = surface;
  // A surface finalized with its window (the window closed) is forgotten then, so that nothing
  // reads it after: a header or modal let go of later finds no window.
  g_object_weak_ref(G_OBJECT(surface), surfaceGone, this);
}

void GtkBackend::removeSurface(SurfaceId surfaceId) {
  headers_->removeSurface(surfaceId);
  if (auto it = surfaces_.find(surfaceId); it != surfaces_.end()) {
    g_object_weak_unref(G_OBJECT(it->second), surfaceGone, this);
    surfaces_.erase(it);
  }
}

void GtkBackend::surfaceGone(gpointer self, GObject *surface) {
  auto &surfaces = static_cast<GtkBackend *>(self)->surfaces_;
  for (auto it = surfaces.begin(); it != surfaces.end(); ++it) {
    if (G_OBJECT(it->second) == surface) {
      surfaces.erase(it);
      return;
    }
  }
}

GtkWidget *GtkBackend::view(Tag tag) const {
  auto it = views_.find(tag);
  return it == views_.end() ? nullptr : it->second;
}

GtkWidget *GtkBackend::surfaceWidget(SurfaceId surfaceId) const {
  auto it = surfaces_.find(surfaceId);
  return it == surfaces_.end() ? nullptr : it->second;
}

ViewData *GtkBackend::data(Tag tag) const {
  return viewData(view(tag));
}

void GtkBackend::hostView(Tag tag, GtkWidget *slot) {
  GtkWidget *widget = view(tag);
  if (!widget) {
    return;
  }
  unhostView(tag);
  GtkWidget *placeholder = makeViewWidget();
  g_object_ref_sink(placeholder);
  gtk_widget_set_child_visible(placeholder, FALSE);
  // Unparenting makes a widget visible again: a covered screen (a tab not chosen) stays hidden.
  gboolean childVisible = gtk_widget_get_child_visible(widget);
  if (GtkWidget *parent = gtk_widget_get_parent(widget)) {
    gtk_widget_insert_after(placeholder, parent, widget);
    gtk_widget_unparent(widget);
  }
  gtk_widget_set_parent(widget, slot);
  gtk_widget_set_child_visible(widget, childVisible);
  hosted_[tag] = {.placeholder = placeholder, .slot = slot};
  gtk_widget_queue_resize(slot);
}

void GtkBackend::unhostView(Tag tag) {
  auto it = hosted_.find(tag);
  if (it == hosted_.end()) {
    return;
  }
  Hosted hosted = it->second;
  hosted_.erase(it);
  GtkWidget *widget = view(tag);
  if (widget && gtk_widget_get_parent(widget) == hosted.slot) {
    gboolean childVisible = gtk_widget_get_child_visible(widget);
    gtk_widget_unparent(widget);
    if (GtkWidget *parent = gtk_widget_get_parent(hosted.placeholder)) {
      gtk_widget_insert_after(widget, parent, hosted.placeholder);
    }
    gtk_widget_set_child_visible(widget, childVisible);
    relayout(widget);
  }
  if (gtk_widget_get_parent(hosted.placeholder)) {
    gtk_widget_unparent(hosted.placeholder);
  }
  g_object_unref(hosted.placeholder);
}

bool GtkBackend::isHosted(Tag tag) const {
  auto it = hosted_.find(tag);
  GtkWidget *widget = view(tag);
  return it != hosted_.end() && widget && gtk_widget_get_parent(widget) == it->second.slot;
}

void GtkBackend::windowRescaled(GtkWidget *window) {
  for (const auto &[tag, widget] : views_) {
    ViewData *d = viewData(widget);
    if (d && d->image && GTK_WIDGET(gtk_widget_get_root(widget)) == window) {
      applyImageProps(*d, windowScale(widget));
    }
  }
}

GtkWidget *GtkBackend::searchEntry(Tag tag) const {
  auto it = searchEntries_.find(tag);
  return it == searchEntries_.end() ? nullptr : it->second;
}

void GtkBackend::runOnUiThread(std::function<void()> task) {
  std::lock_guard lock(tasksMutex_);
  tasks_.push_back(std::move(task));
  if (drainSource_ == 0) {
    // One idle at the default priority, above GDK's redraw, drains the queue in order.
    drainSource_ = g_idle_add_full(
        G_PRIORITY_DEFAULT,
        [](gpointer self) -> gboolean {
          static_cast<GtkBackend *>(self)->drain();
          return G_SOURCE_REMOVE;
        },
        this, nullptr);
  }
}

void GtkBackend::drain() {
  std::deque<std::function<void()>> tasks;
  {
    std::lock_guard lock(tasksMutex_);
    tasks.swap(tasks_);
    drainSource_ = 0;
  }
  for (auto &task : tasks) {
    task();
  }
}

bool GtkBackend::onUiThread() const {
  return std::this_thread::get_id() == uiThread_;
}

void GtkBackend::serviceUiThread() {
  drain();
  g_main_context_iteration(nullptr, FALSE);
}

namespace {

// react-native-svg's elements draw nothing of their own: the svg draws them. A foreignObject's
// views stay hidden with them.
void hideSvgElement(GtkWidget *widget) {
  const std::string &component = viewData(widget)->component;
  if (component.starts_with("RNSVG") && component != "RNSVGSvgView") {
    gtk_widget_set_child_visible(widget, FALSE);
  }
}

// Takes `widget` out of its parent, if it has one. GTK makes an unparented widget visible again:
// one setCovered or hideSvgElement hid stays hidden where it is inserted next.
void unparentStayingHidden(GtkWidget *widget) {
  if (gtk_widget_get_parent(widget)) {
    gboolean childVisible = gtk_widget_get_child_visible(widget);
    gtk_widget_unparent(widget);
    gtk_widget_set_child_visible(widget, childVisible);
  }
}

} // namespace

namespace {

// The view's accessible description: its hint, else its tooltip. Both write the same GTK property,
// `gtk_widget_set_tooltip_text` on every call and `applyAccessibility` from the hint, so after
// either has run this settles it: a tooltip never takes a hint's place, and names a view with none.
// A native control is the element assistive technology operates, so the words go on it
// (applyControlProps keeps them there through its own updates).
void describe(const ViewData &d, const std::string &hint) {
  const std::string &words = hint.empty() ? d.desktop.tooltip : hint;
  GtkAccessible *accessible = GTK_ACCESSIBLE(relationWidget(d));
  if (words.empty()) {
    gtk_accessible_reset_property(accessible, GTK_ACCESSIBLE_PROPERTY_DESCRIPTION);
  } else {
    gtk_accessible_update_property(accessible, GTK_ACCESSIBLE_PROPERTY_DESCRIPTION, words.c_str(), -1);
  }
}

#if NGN_WEBKIT
// An RNCWebView's props, read by the library's glue, into its web view.
void applyWebView(ViewData &d) {
  auto &glue = libraryGlue();
  if (!d.web || !d.props || !glue.webViewConfig) {
    return;
  }
  if (auto config = glue.webViewConfig(*d.props)) {
    // Into the widget the view has now, which a change of role trades for another.
    applyWebSurface(*d.web, d.widget, *config);
  }
}
#endif

} // namespace

void GtkBackend::createView(const ShadowView &view) {
  GtkWidget *widget = makeViewWidget(accessibleRole(view), std::string_view(view.componentName) == "Paragraph");
  g_object_ref_sink(widget);
  ViewData *d = viewData(widget);
  d->tag = view.tag;
  d->component = view.componentName;
  d->props = view.props;
  d->state = view.state;
  d->emitter = view.eventEmitter;
  d->surfaceId = view.surfaceId;
  d->layout = view.layoutMetrics;
  if (d->component == "TextInput") {
    makeTextField(widget, *d);
  } else if (d->component == "ScrollView") {
    makeScrollView(widget, *d);
    applyScrollViewState(*d);
  } else if (d->component == "Image") {
    makeImageView(widget, *d);
#if NGN_GSTREAMER
  } else if (d->component == VideoViewComponentName) {
    // The view's events reach whichever emitter the view has when they come.
    d->video = makeVideoSurface(widget, [this, tag = view.tag](const std::string &name) {
      auto found = views_.find(tag);
      ViewData *data = found != views_.end() ? viewData(found->second) : nullptr;
      if (data && data->emitter) {
        if (auto emitter = std::dynamic_pointer_cast<const facebook::react::ViewEventEmitter>(data->emitter)) {
          emitter->dispatchEvent(name, folly::dynamic::object(), facebook::react::RawEvent::Category::Discrete);
        }
      }
    });
  } else if (d->component == CameraComponentName) {
    d->camera = makeCameraSurface(widget, view.tag, [this, tag = view.tag](const std::string &name, folly::dynamic payload) {
      auto found = views_.find(tag);
      ViewData *data = found != views_.end() ? viewData(found->second) : nullptr;
      if (data && data->emitter) {
        if (auto emitter = std::dynamic_pointer_cast<const facebook::react::ViewEventEmitter>(data->emitter)) {
          emitter->dispatchEvent(name, std::move(payload), facebook::react::RawEvent::Category::Discrete);
        }
      }
    });
#endif
#if NGN_WEBKIT
  } else if (d->component == "RNCWebView") {
    d->web = makeWebSurface(
        sharedNavigationLocks(),
        [this, tag = view.tag](const std::string &name, folly::dynamic payload) {
          auto found = views_.find(tag);
          ViewData *data = found != views_.end() ? viewData(found->second) : nullptr;
          if (data && data->emitter) {
            data->emitter->dispatchEvent(name, std::move(payload), facebook::react::RawEvent::Category::Discrete);
          }
        },
        [](const std::string &url) { openUri(url, [](bool) {}); });
#endif
  } else if (d->component == "RNSScreenStackHeaderConfig") {
    // What of a header shows is in the window's header bar: its subtree is neither drawn nor hit
    // in the content.
    gtk_widget_set_child_visible(widget, FALSE);
    hooks.containerRoot(view.tag, true);
  } else if (d->component == SidebarSectionComponentName) {
    // Its source list draws it, over the space it takes (split-view.h).
    gtk_widget_set_child_visible(widget, FALSE);
  } else if (d->component == "RNSSearchBar") {
    GtkWidget *entry = makeSearchEntry(*this, view.tag);
    searchEntries_[view.tag] = GTK_WIDGET(g_object_ref_sink(entry));
    if (view.props) {
      applySearchBar(entry, *view.props);
    }
  }
  hideSvgElement(widget);
  makeControl(widget, *d);
  if (auto accessibility = accessibilityOf(view)) {
    applyAccessibility(accessibleWidget(*d), *accessibility);
    d->hint = accessibility->hint;
    describe(*d, d->hint);
    applyActions(*d, *accessibility);
  }
  applyViewProps(widget, *d);
  pressOnKeys(widget);
  views_[view.tag] = widget;
#if NGN_GSTREAMER
  // Once registered, so what they send at once reaches the view: a frame the player shows already,
  // as the first, and a camera's mountError.
  if (auto video = std::dynamic_pointer_cast<const VideoViewProps>(view.props); d->video && video) {
    applyVideoSurface(*d->video, videoViewModel(video->values));
  }
  if (auto camera = std::dynamic_pointer_cast<const CameraProps>(view.props); d->camera && camera) {
    applyCameraSurface(*d->camera, *camera);
  }
#endif
#if NGN_WEBKIT
  applyWebView(*d);
#endif
  if (view.tag == view.surfaceId) {
    if (auto it = surfaces_.find(view.surfaceId); it != surfaces_.end()) {
      gtk_widget_set_parent(widget, it->second);
    }
  }
}

void GtkBackend::deleteView(SurfaceId, Tag tag) {
  auto it = views_.find(tag);
  if (it == views_.end()) {
    return;
  }
  modals_->unmounted(tag);
  headers_->forget(tag);
  relations_.erase(tag);
  splitViews_->deleted(tag);
  unhostView(tag);
  if (viewData(it->second)->component == "RNSScreenStackHeaderConfig") {
    hooks.containerRoot(tag, false);
  }
  if (auto entry = searchEntries_.find(tag); entry != searchEntries_.end()) {
    if (gtk_widget_get_parent(entry->second)) {
      gtk_widget_unparent(entry->second);
    }
    g_object_unref(entry->second);
    searchEntries_.erase(entry);
  }
  if (gtk_widget_get_parent(it->second)) {
    gtk_widget_unparent(it->second);
  }
  g_object_unref(it->second);
  views_.erase(it);
}

void GtkBackend::insertChild(SurfaceId surfaceId, Tag parent, Tag child, int index) {
  auto p = views_.find(parent), c = views_.find(child);
  if (p == views_.end() || c == views_.end()) {
    return;
  }
  unhostView(child);
  unparentStayingHidden(c->second);
  // Fabric's order is the drawing order. The index counts views only: a TextInput's field is a
  // child of its own, after them.
  GtkWidget *parentWidget = contentWidget(p->second);
  GtkWidget *sibling = gtk_widget_get_first_child(parentWidget);
  for (int i = 0; sibling; sibling = gtk_widget_get_next_sibling(sibling)) {
    if (!NGN_IS_VIEW(sibling) || i++ == index) {
      break;
    }
  }
  gtk_widget_insert_before(c->second, parentWidget, sibling);
  // An svg element's view stays hidden, however it came here.
  hideSvgElement(c->second);
  // An Image's source was picked before it had a window, at the first monitor's scale.
  if (ViewData *d = viewData(c->second); d && d->image) {
    applyImageProps(*d, windowScale(c->second));
  }
  if (viewData(c->second)->component == "ModalHostView") {
    modals_->mounted(surfaceId, child);
  }
  splitViews_->inserted(parent, child);
}

void GtkBackend::removeChild(SurfaceId, Tag parent, Tag child, int) {
  modals_->unmounted(child);
  unhostView(child);
  if (auto c = views_.find(child); c != views_.end()) {
    unparentStayingHidden(c->second);
  }
  splitViews_->removed(parent, child);
}

void GtkBackend::updateProps(const ShadowView &view) {
  auto it = views_.find(view.tag);
  if (it == views_.end()) {
    return;
  }
  ViewData *d = viewData(it->second);
  d->props = view.props;
  forgetText(*d);
  followRole(view);
  applyViewProps(it->second, *d);
  if (auto accessibility = accessibilityOf(view)) {
    applyAccessibility(accessibleWidget(*d), *accessibility);
    d->hint = accessibility->hint;
    describe(*d, d->hint);
    applyActions(*d, *accessibility);
  }
  applyTextFieldProps(*d);
  applyScrollViewProps(*d);
  applyControlProps(*d);
  if (d->image) {
    applyImageProps(*d, windowScale(it->second));
  }
#if NGN_GSTREAMER
  if (auto video = std::dynamic_pointer_cast<const VideoViewProps>(view.props); d->video && video) {
    applyVideoSurface(*d->video, videoViewModel(video->values));
  }
  if (auto camera = std::dynamic_pointer_cast<const CameraProps>(view.props); d->camera && camera) {
    applyCameraSurface(*d->camera, *camera);
  }
#endif
#if NGN_WEBKIT
  applyWebView(*d);
#endif
  if (GtkWidget *entry = searchEntry(view.tag); entry && view.props) {
    applySearchBar(entry, *view.props);
  }
  splitViews_->propsChanged(view.tag);
  relayout(it->second);
}

void GtkBackend::updateState(const ShadowView &view) {
  if (auto it = views_.find(view.tag); it != views_.end()) {
    ViewData *d = viewData(it->second);
    bool paragraph = d->component == "Paragraph";
    std::string before = d->state && paragraph ? paragraphText(d->state) : std::string();
    std::string after = view.state && paragraph ? paragraphText(view.state) : std::string();
    // The old text goes before the contents change, the new one comes after.
    if (before != after) {
      accessibleTextRemoved(d->widget, before);
    }
    d->state = view.state;
    forgetText(*d);
    applyScrollViewState(*d);
    // A Paragraph's label is its text, which is in its state, and so is whether it is static text
    // or no element at all.
    followRole(view);
    if (auto accessibility = accessibilityOf(view)) {
      applyAccessibility(accessibleWidget(*d), *accessibility);
      d->hint = accessibility->hint;
      describe(*d, d->hint);
    applyActions(*d, *accessibility);
    }
    if (before != after) {
      accessibleTextInserted(d->widget, after);
    }
    gtk_widget_queue_draw(d->widget);
  }
}

void GtkBackend::applyActions(ViewData &d, const AxInfo &info) {
  // A native control and a text input's field are GTK's own widgets, with GTK's own actions.
  if (d.field || d.control) {
    return;
  }
  applyAccessibleActions(
      d.widget, info,
      {.perform = [this](GtkWidget *widget, AxVerb verb) { return performVerb(widget, verb); },
       .send =
           [](GtkWidget *widget, const std::string &name) {
             ViewData *v = viewData(widget);
             auto props = v ? std::dynamic_pointer_cast<const facebook::react::ViewProps>(v->props) : nullptr;
             auto emitter = v ? std::dynamic_pointer_cast<const facebook::react::ViewEventEmitter>(v->emitter) : nullptr;
             return props && sendAxAction(*props, emitter.get(), name);
           }});
}

bool GtkBackend::performVerb(GtkWidget *widget, AxVerb verb) {
  ViewData *v = viewData(widget);
  auto props = v ? std::dynamic_pointer_cast<const facebook::react::ViewProps>(v->props) : nullptr;
  auto emitter = v ? std::dynamic_pointer_cast<const facebook::react::ViewEventEmitter>(v->emitter) : nullptr;
  if (!props) {
    return false;
  }
  SurfaceId surface = v->surfaceId;
  Tag tag = v->tag;
  return performAxVerb(*props, emitter.get(), verb, [this, surface, tag] { return hooks.activate(surface, tag); });
}

namespace {

// The key that pressed a view and is still down, on the view's widget: its repeats press nothing.
constexpr const char *kPressingKey = "ngn-pressing-key";

} // namespace

void GtkBackend::pressOnKeys(GtkWidget *widget) {
  GtkEventController *keys = gtk_event_controller_key_new();
  g_signal_connect(keys, "key-pressed", G_CALLBACK(+[](GtkEventControllerKey *c, guint keyval, guint, GdkModifierType state, gpointer self) -> gboolean {
    GtkWidget *view = gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(c));
    bool space = keyval == GDK_KEY_space || keyval == GDK_KEY_KP_Space;
    bool enter = keyval == GDK_KEY_Return || keyval == GDK_KEY_KP_Enter || keyval == GDK_KEY_ISO_Enter;
    if ((!space && !enter) || (state & (GDK_CONTROL_MASK | GDK_ALT_MASK | GDK_SUPER_MASK))) {
      return FALSE;
    }
    if (GPOINTER_TO_UINT(g_object_get_data(G_OBJECT(view), kPressingKey)) == keyval) {
      return TRUE;
    }
    // The view's own focus, not a widget's inside it, as the press bubbles up.
    GtkRoot *root = gtk_widget_get_root(view);
    if (!root || gtk_root_get_focus(root) != view) {
      return FALSE;
    }
    if (enter && GTK_IS_WINDOW(root) && keyButton(GTK_WINDOW(root), false)) {
      return FALSE;
    }
    if (!static_cast<GtkBackend *>(self)->performVerb(view, AxVerb::Press)) {
      return FALSE;
    }
    g_object_set_data(G_OBJECT(view), kPressingKey, GUINT_TO_POINTER(keyval));
    return TRUE;
  }), this);
  g_signal_connect(keys, "key-released", G_CALLBACK(+[](GtkEventControllerKey *c, guint keyval, guint, GdkModifierType, gpointer) {
    GtkWidget *view = gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(c));
    if (GPOINTER_TO_UINT(g_object_get_data(G_OBJECT(view), kPressingKey)) == keyval) {
      g_object_set_data(G_OBJECT(view), kPressingKey, nullptr);
    }
  }), nullptr);
  gtk_widget_add_controller(widget, keys);
  // A release the view never hears, as the press moved the focus away, ends the key's hold too.
  g_signal_connect(widget, "notify::has-focus", G_CALLBACK(+[](GtkWidget *view, GParamSpec *, gpointer) {
    g_object_set_data(G_OBJECT(view), kPressingKey, nullptr);
  }), nullptr);
}

void GtkBackend::followRole(const ShadowView &view) {
  auto it = views_.find(view.tag);
  GtkAccessibleRole role = accessibleRole(view);
  if (it == views_.end() || gtk_accessible_get_accessible_role(GTK_ACCESSIBLE(it->second)) == role) {
    return;
  }
  GtkWidget *old = it->second;
  GtkWidget *next = makeViewWidget(role, isTextWidget(old));
  pressOnKeys(next);
  g_object_ref_sink(next);
  // What the backend set on the old widget that the view's props and state do not set again below.
  gtk_widget_set_child_visible(next, gtk_widget_get_child_visible(old));
  gtk_widget_set_focusable(next, gtk_widget_get_focusable(old));
  gtk_widget_set_focus_on_click(next, gtk_widget_get_focus_on_click(old));
  gtk_widget_set_can_target(next, gtk_widget_get_can_target(old));
  gtk_widget_set_tooltip_text(next, gtk_widget_get_tooltip_text(old));
  if (GdkCursor *cursor = gtk_widget_get_cursor(old)) {
    gtk_widget_set_cursor(next, cursor);
  }
  // The focus, wherever in the subtree it is: moving a widget out from under its parent takes it.
  GtkRoot *root = gtk_widget_get_root(old);
  GtkWidget *focus = root ? gtk_root_get_focus(root) : nullptr;
  if (focus && focus != old && !gtk_widget_is_ancestor(focus, old)) {
    focus = nullptr;
  }
  // The view's data (its props, state, layout and text field) goes with it; the old widget keeps
  // the new one's empty data to free.
  swapViewData(old, next);
  // The focus moving to its replacement is no focus change for the view (focus.h).
  g_object_set_data(G_OBJECT(old), "ngn-replaced-by", next);
  // A state update replaces a Paragraph's widget with no props update to follow.
  applyViewProps(next, *viewData(next));
  // A focused field's GtkText loses the focus as it moves and takes it back after: the app hears
  // neither.
  TextField *field = focus ? textFieldOf(focus) : nullptr;
  ViewData *fieldView = field ? std::exchange(field->view, nullptr) : nullptr;
  // In the old one's place among its siblings, with its children in their order.
  if (GtkWidget *parent = gtk_widget_get_parent(old)) {
    gtk_widget_insert_after(next, parent, old);
    gtk_widget_unparent(old);
  }
  while (GtkWidget *child = gtk_widget_get_first_child(old)) {
    g_object_ref(child);
    // Unparenting makes a child visible again: a covered screen stays hidden.
    gboolean childVisible = gtk_widget_get_child_visible(child);
    gtk_widget_unparent(child);
    gtk_widget_insert_before(child, next, nullptr);
    gtk_widget_set_child_visible(child, childVisible);
    g_object_unref(child);
  }
  // An Image hears a new scale through its widget: the new one listens too, and keeps the load.
  // Once parented, so it picks by its window's scale rather than the first monitor's.
  if (viewData(next)->image) {
    makeImageView(next, *viewData(next));
  }
  it->second = next;
  // GTK's relations point at widgets: the view's own go onto its new widget, and those of the views
  // that name it move to it.
  auto names = [&](const std::vector<Tag> &tags) { return std::find(tags.begin(), tags.end(), view.tag) != tags.end(); };
  for (const auto &[source, relations] : relations_) {
    if (source == view.tag || names(relations.labelledBy) || names(relations.describedBy)) {
      applyRelations(source);
    }
  }
  if (field && GTK_IS_TEXT(focus)) {
    // Focusing a GtkText selects all of it: the caret stays where the user left it.
    gtk_text_grab_focus_without_selecting(GTK_TEXT(focus));
  } else if (focus) {
    gtk_widget_grab_focus(focus == old ? next : focus);
  }
  if (fieldView) {
    field->view = fieldView;
  }
  g_object_unref(old);
}

void GtkBackend::updateLayout(const ShadowView &view) {
  if (auto it = views_.find(view.tag); it != views_.end()) {
    ViewData *d = viewData(it->second);
    bool resized = d->layout.frame.size != view.layoutMetrics.frame.size;
    d->layout = view.layoutMetrics;
    forgetText(*d);
    // A slot is measured from the view it hosts, and GTK keeps a measurement until a resize.
    if (auto hosted = hosted_.find(view.tag); resized && hosted != hosted_.end()) {
      gtk_widget_queue_resize(hosted->second.slot);
    }
    // A field's natural alignment follows the layout's direction, and a scroll view's scroll bars
    // the content's size against its own.
    applyTextFieldProps(*d);
    updateScrollers(*d);
    relayout(it->second);
  }
}

void GtkBackend::updateEventEmitter(const ShadowView &view) {
  if (auto it = views_.find(view.tag); it != views_.end()) {
    viewData(it->second)->emitter = view.eventEmitter;
  }
}

void GtkBackend::dispatchCommand(Tag tag, const std::string &name, const folly::dynamic &args) {
  if (auto it = views_.find(tag); it != views_.end()) {
    textFieldCommand(*viewData(it->second), name, args);
    if (GtkWidget *entry = searchEntry(tag)) {
      runSearchBarCommand(entry, name, args);
    }
    scrollViewCommand(*viewData(it->second), name, args);
    controlCommand(*viewData(it->second), name, args);
#if NGN_WEBKIT
    if (auto &web = viewData(it->second)->web) {
      webSurfaceCommand(*web, name, args);
    }
#endif
  }
}

void GtkBackend::setCovered(SurfaceId, Tag tag, bool covered) {
  if (auto it = views_.find(tag); it != views_.end()) {
    gtk_widget_set_child_visible(it->second, !covered);
    // A child shown again has no allocation until its parent allocates it.
    relayout(it->second);
    // A window split view in it is no longer shown, or shown again: the header bar follows.
    splitViews_->placeHeaders();
  }
}

void GtkBackend::setPresented(SurfaceId surfaceId, Tag screen, bool presented) {
  modals_->setPresented(surfaceId, screen, presented);
}

void GtkBackend::setFrontHeader(SurfaceId surfaceId, const std::optional<ScreenStacks::FrontHeader> &header) {
  headers_->show(surfaceId, header);
}

void GtkBackend::setAccessibilityRelations(SurfaceId, Tag tag, const AxRelations &relations) {
  if (relations.empty()) {
    relations_.erase(tag);
  } else {
    relations_[tag] = relations;
  }
  applyRelations(tag);
}

void GtkBackend::applyRelations(Tag tag) {
  GtkWidget *widget = view(tag);
  if (!widget) {
    return;
  }
  auto it = relations_.find(tag);
  AxRelations relations = it == relations_.end() ? AxRelations{} : it->second;
  GtkAccessible *source = GTK_ACCESSIBLE(relationWidget(*viewData(widget)));
  auto point = [&](GtkAccessibleRelation relation, const std::vector<Tag> &tags) {
    GList *targets = nullptr;
    for (Tag target : tags) {
      if (GtkWidget *w = view(target)) {
        targets = g_list_append(targets, relationWidget(*viewData(w)));
      }
    }
    if (targets) {
      // A list of references goes in a GValue as a GList, which GTK keeps: the varargs form takes
      // them one by one, up to a null.
      GValue value = G_VALUE_INIT;
      g_value_init(&value, G_TYPE_POINTER);
      g_value_set_pointer(&value, targets);
      // GTK compares two lists of references by membership, so one in another order is "the same"
      // and would keep the old order: the old value goes first.
      gtk_accessible_reset_relation(source, relation);
      gtk_accessible_update_relation_value(source, 1, &relation, &value);
      g_value_unset(&value);
    } else {
      gtk_accessible_reset_relation(source, relation);
    }
  };
  point(GTK_ACCESSIBLE_RELATION_LABELLED_BY, relations.labelledBy);
  point(GTK_ACCESSIBLE_RELATION_DESCRIBED_BY, relations.describedBy);
}

void GtkBackend::didMount(SurfaceId surfaceId) {
  modals_->settle();
  splitViews_->layOut();
  splitViews_->placeHeaders();
  headers_->refresh();
  if (onMount) {
    onMount(surfaceId);
  }
}

void GtkBackend::updateDesktopProps(SurfaceId, Tag tag, const DesktopProps &props) {
  if (auto it = views_.find(tag); it != views_.end()) {
    ViewData *d = viewData(it->second);
    bool retitled = d->desktop.tooltip != props.tooltip;
    d->desktop = props;
    if (retitled) {
      // GTK shows it itself once the pointer has rested on the widget; null takes it away.
      gtk_widget_set_tooltip_text(it->second, props.tooltip.empty() ? nullptr : props.tooltip.c_str());
      describe(*d, d->hint);
    }
    applyFocusable(it->second, *d);
    updateScrollers(*d);
  }
}

void GtkBackend::setSplitView(SurfaceId surfaceId, Tag split, bool window) {
  splitViews_->place(surfaceId, split, window);
}

void GtkBackend::setSourceLists(SurfaceId, Tag parent, const std::vector<SourceList> &lists) {
  splitViews_->setSourceLists(parent, lists);
}

void GtkBackend::announce(SurfaceId surfaceId, const Announcement &announcement) {
  announceOn(surfaceWidget(surfaceId), announcement);
}

void GtkBackend::setSvgDrawing(SurfaceId, Tag svg, std::shared_ptr<const SvgDocument> document) {
  if (auto it = views_.find(svg); it != views_.end() && viewData(it->second)->component == "RNSVGSvgView") {
    viewData(it->second)->svg = std::move(document);
    gtk_widget_queue_draw(it->second);
  }
}

std::vector<facebook::react::ComponentDescriptorProvider> GtkBackend::componentProviders() const {
  return libraryComponents();
}

} // namespace ngn::gtk
