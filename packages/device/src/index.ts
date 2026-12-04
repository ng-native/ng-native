/**
 * The host: the device, the operating system, and the user's settings.
 *
 * Every capability here is a service with its own factory, so injecting one is the whole setup
 * and one nobody injects is never constructed. Off a device each falls back to doing nothing,
 * which is what makes the whole package importable by the test suite.
 */
export {
  Accessibility,
  type AccessibilitySettings,
  type AccessibilitySource,
} from './accessibility.ts';
export { AppState, type AppStateSource, type AppStatus } from './app-state.ts';
export { ColorScheme, type ColorSchemeSource, type Scheme } from './color-scheme.ts';
export {
  currentConditions,
  deviceTokens,
  hairlineTokens,
  watchConditions,
  type WatchOptions,
} from './conditions.ts';
export {
  DeepLinks,
  deepLinkSource,
  pathOf,
  type AppSettingsPage,
  type DeepLinkSource,
} from './deep-links.ts';
export {
  Direction,
  type DirectionContext,
  type DirectionSource,
  type LayoutDirection,
} from './direction.ts';
export {
  androidPermission,
  type AndroidPermissions,
  type PermissionAnswer,
} from './android-permissions.ts';
export { DevMenu, type DevMenuSource, type NativeDevMenu } from './dev-menu.ts';
export { Dialogs, dialogSource, type Choice, type NativeDialogs } from './dialogs.ts';
export {
  LayoutAnimation,
  type LayoutChange,
  type LayoutEasing,
  type NativeLayoutAnimation,
} from './layout-animation.ts';
export { Sharing, type NativeSharing, type ShareRequest } from './sharing.ts';
export { Vibration, type NativeVibration } from './vibration.ts';
export { HardwareBack, hardwareBackSource, type HardwareBackSource } from './hardware-back.ts';
export {
  KEYBOARD_MOTION,
  Keyboard,
  keyboardSource,
  type KeyboardMetrics,
  type KeyboardMotion,
  type KeyboardSource,
} from './keyboard.ts';
export type { NativeKeyboardEvent } from './react-native.ts';
export { SafeArea, type Frame, type Insets } from './safe-area.ts';
export { COMPACT_WIDTH, Screen, type ScreenSource, type Size, type Sizes } from './screen.ts';
export {
  StatusBar,
  statusBarSource,
  type PlatformStatusBarStyle,
  type StatusBarSource,
  type StatusBarState,
  type StatusBarStyle,
} from './status-bar.ts';
export {
  TopClaim,
  WindowClaims,
  onWindowFront,
  sharedBySource,
  type Claim,
} from './window-claims.ts';
export {
  NavigationBar,
  navigationBarSource,
  type NavigationBarSource,
  type NavigationBarState,
  type NavigationBarStyle,
} from './navigation-bar.ts';
export { SCREEN_IN_FRONT } from './screen-in-front.ts';
export { SCREEN_SHOWN } from './screen-shown.ts';
export { IN_FORM_SHEET } from './in-form-sheet.ts';
export { outputListened } from './output-listened.ts';
export { NATIVE_HISTORY } from './native-history.ts';
export { APPLE, DESKTOP, OS, OS_NAMES, type OsName } from './os.ts';
export {
  MENU_MODEL,
  createMenuModel,
  defaultMenuBar,
  isSeparator,
  mergeMenuBar,
  menuModelInTreeOrder,
  treeOrder,
  type MenuEntry,
  type MenuGroupModel,
  type MenuGroupRole,
  type MenuItemModel,
  type MenuModel,
  type MenuRole,
  type MenuSeparator,
} from './menu-model.ts';
export {
  isEditingShortcut,
  matchesShortcut,
  navigationShortcut,
  parseShortcut,
  shortcutFires,
  type KeyChord,
  type ParsedShortcut,
  type ShortcutOs,
} from './shortcut.ts';
export {
  Processes,
  UndeclaredCapabilityError,
  type ChildProcess,
  type NativeProcesses,
  type ProcessEvent,
  type ProcessExit,
  type SpawnOptions,
} from './processes.ts';
export {
  SEARCH_PATH,
  SpawnRuleError,
  compileCapability,
  filterEnvironment,
  matchArguments,
  matchSpawn,
  parseArgument,
  programProblem,
  resolveProgram,
  type ArgumentRule,
  type CompiledCapability,
  type PlaceholderValues,
  type ProgramLookup,
  type SpawnCapability,
  type SpawnMatch,
} from './spawn-rules.ts';
export {
  desktopOptionProblems,
  pathAllowed,
  pathProblem,
  validateDesktopOptions,
  type DesktopCapabilities,
  type DesktopOptions,
  type DocumentType,
  type PathCapability,
} from './desktop-options.ts';
export {
  macosPermissions,
  type ExpoPermissionConfig,
  type MacosPermissions,
} from './desktop-permissions.ts';
export {
  Menus,
  menuActionId,
  menusSource,
  serializeMenu,
  type NativeMenuEntry,
  type NativeMenuEvent,
  type NativeMenus,
  type NativeWindowHistory,
  type NativeShortcut,
  type SerializedMenu,
} from './menus.ts';
export { Dock, type NativeDock } from './dock.ts';
export { nativeSplitViews } from './split-views.ts';
export { KEYBOARD_FOCUS, reportKeyboardFocusable } from './keyboard-focus.ts';
export {
  DragAndDrop,
  dragAndDropSource,
  type NativeDragAndDrop,
  type NativeDragItem,
  type NativeDropEvent,
} from './drag-and-drop.ts';
export { UndoStack, type NativeUndo, type NativeUndoEvent, type UndoAction } from './undo-stack.ts';
export {
  OS_SUPPORT,
  SUPPORT_OSES,
  platformsLine,
  supportRowOf,
  type OsSupportRow,
  type SupportOs,
} from './os-support.ts';
export { Shell, type NativeShell } from './shell.ts';
export {
  Tray,
  type NativeTray,
  type NativeTrayEvent,
  type NativeTrayIcon,
  type TrayIconModel,
} from './tray.ts';
export { SIDEBAR_SELECTION } from './sidebar-selection.ts';
export { expoViewName } from './expo-view-name.ts';
export { hostInputNames, ownHost } from './own-host.ts';
export { WINDOW_NAVIGATOR, type WindowNavigator } from './window-navigator.ts';
export {
  AppWindows,
  CURRENT_WINDOW,
  MAIN_WINDOW_OPTIONS,
  WINDOW_MOUNTER,
  provideMainWindow,
  type AppWindow,
  type CloseGuard,
  type ComponentWindowOptions,
  type MainWindowOptions,
  type NativeWindowEvent,
  type NativeWindowRequest,
  type NativeWindows,
  type RouteWindowOptions,
  type TitleBar,
  type WindowMount,
  type WindowMounter,
  type WindowOptions,
  windowsSource,
} from './app-windows.ts';
export {
  APP_LIFECYCLE_OPTIONS,
  AppLifecycle,
  WILL_QUIT_DEADLINE_MS,
  provideAppLifecycle,
  quitsWithLastWindow,
  type AppLifecycleOptions,
} from './app-lifecycle.ts';
export { OS_VERSION } from './os-version.ts';
export { injectToken, type InjectTokenOptions } from './inject-token.ts';
export { type ControlSize } from './control-size.ts';
export { SVG_ICON_RENDERER, type SvgIconRenderer } from './svg-icon-renderer.ts';
export {
  RESTORABLE_WINDOWS,
  WINDOW_RESTORE_STORE,
  provideRestorableWindows,
  type RestoredWindow,
  type WindowRestoreStore,
} from './window-restore.ts';
export { buildMenuTemplate, type MenuTemplate } from './menu-template.ts';
export {
  INTERACTION_OBSERVERS,
  MAX_TEXT_LENGTH,
  describeElement,
  interactionObservers,
  notifyInteraction,
  provideInteractionObserver,
  textWithin,
  type InteractionDirection,
  type InteractionEvent,
  type InteractionGesture,
  type InteractionObserver,
  type InteractionType,
} from './interaction-observer.ts';
