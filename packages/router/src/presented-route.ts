/**
 * A page presented over whatever is showing, when its url belongs to a tab that is not.
 *
 * The router puts a route where its url sits in the route tree: `/invoices/7` is the Invoices
 * tab's, so navigating there selects that tab and shows the page in its stack. A sheet over the
 * tab the user is on has to be somewhere else, and the router has a place for that, a named
 * outlet at the root. So the page's route gets a copy there, made the first time it is presented,
 * and `present()` navigates to the copy: `/home(presented:invoices/7)`. The router still runs the
 * navigation, so the page's guards, resolvers, lazy component and params are what they are in its
 * tab, and a back goes through history as any other does.
 *
 * A url can name the copy before the page was ever presented: a launch link written with the
 * outlet, a reload going back to it, or the app's own `navigateByUrl`. `copyPresentedPages` gives
 * the page its copy as the router matches such a url, so each of them works as `present()` does.
 */
import { DestroyRef, ErrorHandler, inject, type ProviderToken } from '@angular/core';
import {
  NavigationStart,
  PRIMARY_OUTLET,
  RedirectCommand,
  Router,
  RoutesRecognized,
  type CanDeactivate,
  type CanDeactivateFn,
  type CanMatchFn,
  type NavigationExtras,
  type Params,
  type Route,
  type RouterStateSnapshot,
  type Routes,
  type UrlTree,
} from '@angular/router';
import { primarySegments, segmentCommands } from './url-commands.ts';

/** The root outlet a page of another tab is presented in. */
export const PRESENTED = 'presented';

/**
 * How many of `segments` a route's path takes, or null when it does not match them or is one this
 * does not follow: a redirect, a custom matcher, a wildcard, or a route of another outlet.
 *
 * ponytail: static and `:param` segments only, which is what a page's url is made of. The rest
 * falls back to presenting the page where its url puts it, as before.
 */
export function taken(route: Route, segments: readonly string[]): number | null {
  if (route.outlet && route.outlet !== PRIMARY_OUTLET) return null;
  if (route.redirectTo !== undefined || route.matcher || route.path === undefined) return null;
  const parts = route.path ? route.path.split('/') : [];
  if (parts.includes('**') || parts.length > segments.length) return null;
  const matches = parts.every((part, index) => part.startsWith(':') || part === segments[index]);
  return matches ? parts.length : null;
}

/** The children each lazily loaded route answered with, or null when they are not plain routes. */
const lazyChildren = new WeakMap<Route, Promise<Routes | null>>();

/**
 * A route's children, loading them when they are lazy. The router loads them again when it
 * navigates, from the same function, which a dynamic import answers from its cache.
 *
 * ponytail: a loader that answers routes, or a module whose default export is routes, as
 * `loadChildren: () => import('./invoices.routes')` does. An NgModule or an observable falls back
 * to presenting the page where its url puts it.
 */
function childrenOf(route: Route): Promise<Routes | null> | Routes | undefined {
  if (route.children || !route.loadChildren) return route.children;
  let loading = lazyChildren.get(route);
  if (!loading) {
    loading = Promise.resolve()
      .then(() => (route.loadChildren as () => unknown)())
      .then((answer) => {
        const routes = (answer as { default?: unknown } | null)?.default ?? answer;
        return Array.isArray(routes) ? (routes as Routes) : null;
      })
      // A loader that fails is the router's to report, when it navigates there as before.
      .catch(() => null);
    lazyChildren.set(route, loading);
  }
  return loading;
}

/** A route on the way that the copy cannot stand in for: the search stops, with no copy made. */
const STOP = Symbol('stop');

/** A route's children, or `STOP` where the copy cannot follow it: see `chainTo`. */
async function followable(route: Route): Promise<Routes | undefined | typeof STOP> {
  if (route.canMatch?.length || route.canLoad?.length) return STOP;
  return (await childrenOf(route)) ?? (route.loadChildren ? STOP : undefined);
}

/**
 * The routes from the root to the one that shows `segments`, null when none of `routes` leads
 * there, or `STOP` at a route with a `canMatch` guard. The router runs that guard against the
 * route and the segments it was matched with, which a copy under another path cannot give it,
 * and leaving it out would let the page match where its own route refuses to. So too at a
 * `canLoad` guard, which the router runs before it loads a route's children: the copy holds them
 * loaded, so it would never run.
 */
async function chainTo(
  routes: Routes,
  segments: readonly string[],
): Promise<Route[] | null | typeof STOP> {
  for (const route of routes) {
    const count = taken(route, segments);
    if (count === null) continue;
    const rest = segments.slice(count);
    const children = await followable(route);
    if (children === STOP) return STOP;
    const inside = children && (await chainTo(children, rest));
    if (inside === STOP) return STOP;
    if (inside) return [route, ...inside];
    // A page of its own: a component, and no children to choose among.
    if (!rest.length && !children && (route.component || route.loadComponent)) return [route];
  }
  return null;
}

/**
 * Every public `Route` field, and whether the page's copy keeps it, so a field Angular adds fails
 * the type check here until it is decided.
 *
 * Left out: `path`, `pathMatch` and `outlet`, which the copy sets itself; `children` and
 * `loadChildren`, as the page has none (`chainTo` only ends at a route without them); `matcher`
 * and `redirectTo`, which `taken` never follows; `canMatch`, which stops the search; `canLoad`,
 * which guards `loadChildren`.
 */
export const PAGE_FIELDS = {
  title: true,
  path: false,
  pathMatch: false,
  matcher: false,
  component: true,
  loadComponent: true,
  errorComponent: true,
  redirectTo: false,
  outlet: false,
  canActivate: true,
  canMatch: false,
  canActivateChild: true,
  canDeactivate: true,
  canLoad: false,
  data: true,
  resolve: true,
  resources: true,
  children: false,
  loadChildren: false,
  runGuardsAndResolvers: true,
  providers: true,
} as const satisfies Record<keyof Route, boolean>;

/**
 * Every public `Route` field, and whether the copy of a route the page sits inside keeps it, as
 * `PAGE_FIELDS` decides them for the page. Each kept one does in the copy what it does in the tab:
 * the deepest `title` names the page when it has none of its own, `canDeactivate` runs when the
 * page is dismissed as when the tab's route is left, and `runGuardsAndResolvers` decides when the
 * route's guards and resolvers run again.
 *
 * Left out: `path`, `pathMatch` and `outlet`, which the copy sets itself; `component`,
 * `loadComponent` and `errorComponent`, as the tab bar and the tab's stack are not what is
 * presented; `children` and
 * `loadChildren`, which the copy replaces with the one route on the way to the page; `matcher`
 * and `redirectTo`, which `taken` never follows; `canMatch` and `canLoad`, which stop the search.
 */
export const ANCESTOR_FIELDS = {
  title: true,
  path: false,
  pathMatch: false,
  matcher: false,
  component: false,
  loadComponent: false,
  errorComponent: false,
  redirectTo: false,
  outlet: false,
  canActivate: true,
  canMatch: false,
  canActivateChild: true,
  canDeactivate: true,
  canLoad: false,
  data: true,
  resolve: true,
  resources: true,
  children: false,
  loadChildren: false,
  runGuardsAndResolvers: true,
  providers: true,
} as const satisfies Record<keyof Route, boolean>;

/** Anything a route's `canDeactivate` lists: a function, or the token of a guard class. */
type DeactivateGuard = CanDeactivateFn<unknown> | ProviderToken<CanDeactivate<unknown>>;

/** The first value of a guard's observable, or its error, as a promise. */
function firstOf(answer: Subscribable): Promise<unknown> {
  let running: { unsubscribe(): void } | undefined;
  return new Promise((next, error) => {
    running = answer.subscribe({ next, error, complete: () => next(true) });
  }).finally(() => running?.unsubscribe());
}

interface Subscribable {
  subscribe(observer: {
    next(value: unknown): void;
    error(error: unknown): void;
    complete(): void;
  }): { unsubscribe(): void };
}

/**
 * A guard of a route above the page, for the page's copy. The tab's component is not presented, so
 * the guard is given null, and one that reads it fails where it works in the tab. A failure is
 * reported and lets the page go: the guard cannot have looked at what it guards, and a navigation
 * that fails would fail on every attempt, with the page stuck up.
 */
function withoutItsComponent(guard: DeactivateGuard): CanDeactivateFn<unknown> {
  return (component, route, state, next) => {
    const errors = inject(ErrorHandler);
    const letGo = (error: unknown): boolean => {
      errors.handleError(error);
      return true;
    };
    try {
      const own = inject(guard as ProviderToken<CanDeactivate<unknown>>, { optional: true });
      const answer: unknown = own
        ? own.canDeactivate(component, route, state, next)
        : (guard as CanDeactivateFn<unknown>)(component, route, state, next);
      const running = answer as Partial<Subscribable & Promise<unknown>> | null | undefined;
      if (running?.subscribe) return firstOf(running as Subscribable).catch(letGo) as never;
      return running?.then ? (running as Promise<never>).catch(letGo) : (answer as never);
    } catch (error) {
      return letGo(error);
    }
  };
}

/** The fields of `route` that `fields` keeps, and nothing else. */
function keptOf(route: Route, fields: Record<keyof Route, boolean>): Route {
  const kept: Record<string, unknown> = {};
  for (const [field, keep] of Object.entries(fields)) {
    const value = (route as Record<string, unknown>)[field];
    if (keep && value !== undefined) kept[field] = value;
  }
  return kept as Route;
}

/** The fields `ANCESTOR_FIELDS` keeps of a route above the page, for its copy. */
function keptAbove(route: Route): Route {
  const kept = keptOf(route, ANCESTOR_FIELDS);
  if (kept.canDeactivate) {
    kept.canDeactivate = (kept.canDeactivate as DeactivateGuard[]).map(withoutItsComponent);
  }
  return kept;
}

/**
 * The page's route as a root route of the presented outlet, under its whole path, inside a copy of
 * each route it sat inside: the fields `ANCESTOR_FIELDS` keeps, such as their guards, providers,
 * resolvers, data and titles, and not their components, as the tab bar and the tab's stack are
 * not what is presented. Angular makes one injector for each of them, so a route's guards, the
 * routes below it and the page share its providers' instances.
 *
 * Every route of the copy is in the presented outlet, and all but the first have an empty path: a
 * route without a component activates its children in its own parent's outlets, and Angular
 * matches the routes below one that took segments in the primary outlet.
 */
function presentedCopy(chain: readonly Route[]): Route {
  const path = chain
    .map((route) => route.path)
    .filter(Boolean)
    .join('/');
  const last = chain.length - 1;
  return chain.reduceRight<Route | undefined>((inside, route, level) => {
    // Public fields only, so nothing Angular made for a route in its tab carries over.
    const own: Route =
      level === last ? keptOf(route, PAGE_FIELDS) : { ...keptAbove(route), children: [inside!] };
    return {
      ...own,
      path: level ? '' : path,
      pathMatch: undefined,
      outlet: PRESENTED,
      [PATH_IN_TAB]: route.path ?? '',
    };
  }, undefined)!;
}

const PATH_IN_TAB = Symbol('path in the tab');

function pathInTab(route: Route): string | undefined {
  return (route as { [PATH_IN_TAB]?: string })[PATH_IN_TAB];
}

function paramsAsInTab(state: RouterStateSnapshot): void {
  let route = state.root.children.find((child) => child.outlet === PRESENTED);
  const segments = route?.url ?? [];
  let params: Params = { ...route?.params };
  let at = 0;
  for (; route?.routeConfig; route = route.firstChild ?? undefined) {
    const path = pathInTab(route.routeConfig);
    if (path === undefined) return;
    const parts = path ? path.split('/') : [];
    const own = segments.slice(at, (at += parts.length));
    const named = parts.flatMap((part, index) =>
      part.startsWith(':') ? [[part.slice(1), own[index]!.path]] : [],
    );
    params = { ...params, ...Object.fromEntries(named), ...own.at(-1)?.parameters };
    route.params = Object.freeze(params);
  }
}

/**
 * The commands that present the page at `path` in the root's presented outlet, having given its
 * route a copy there, or null when the config is not one this follows.
 */
export async function presentedCommands(router: Router, path: string): Promise<unknown[] | null> {
  // Parsed, so the routes are matched against decoded segments and the escapes are written once.
  const parsed = primarySegments(router, path);
  const segments = parsed.map((segment) => segment.path);
  dropCopiesOfReset(router);
  const config = router.config;
  const chain = await chainTo(config, segments);
  // Routes reset while lazy children loaded: the copy is made from the routes the router has.
  if (router.config !== config) return presentedCommands(router, path);
  if (!chain || chain === STOP) return null;
  const order = await orderIn(config, chain);
  if (router.config !== config) return presentedCommands(router, path);
  // Nothing awaited from here, so a call for the same page cannot add its copy a second time.
  const copy = presentedCopy(chain);
  const copied = router.config.some(
    (route) => route.outlet === PRESENTED && route.path === copy.path,
  );
  if (!copied) {
    // The router matches the copies in their order, so they keep the one their routes have in the
    // tab, not the one their pages were presented in: `library/:id` presented before `library/new`
    // would take `/library/new` too. All of them come before the route that makes a missing one.
    const after = router.config.findIndex((route) => {
      const other = orderOf(route);
      return route.outlet === PRESENTED && other !== undefined && comesBefore(order, other);
    });
    const at = after === -1 ? router.config.findIndex(makesCopies) : after;
    const placed: Copy = { ...copy, [ORDER]: order };
    if (at === -1) router.config.push(placed);
    else router.config.splice(at, 0, placed);
  }
  return [{ outlets: { [PRESENTED]: parsed.flatMap(segmentCommands) } }];
}

/** The id of the navigation each router starts again from `copyThenMatch`: see there. */
const retried = new WeakMap<Router, number>();

/**
 * The router reaches this route only when no copy took the url's presented outlet. The page is
 * given its copy, and the navigation starts again, to the same url with the same state, with the
 * copy there. Again even when the copy was there by then, made for a navigation this one
 * superseded after the router had read the routes. Once only: a url whose page has no route this
 * follows, or that its copy does not take, fails as it would without this route, with `NG04002`.
 */
const copyThenMatch: CanMatchFn = async (_route, segments) => {
  const router = inject(Router);
  const navigation = router.currentNavigation();
  if (!navigation || retried.get(router) === navigation.id) return false;
  // Written with its escapes, so a segment such as `AC%2FDC` stays one segment.
  const path = `/${segments.map((segment) => segment.toString()).join('/')}`;
  if (!(await presentedCommands(router, path))) return false;
  // Superseded meanwhile: the next id is the navigation that superseded this one, not a retry.
  if (router.currentNavigation()?.id !== navigation.id) return false;
  // The router starts the navigation a redirect asks for next, under the next id.
  retried.set(router, navigation.id + 1);
  return new RedirectCommand(navigation.extractedUrl, { state: navigation.extras.state });
};

/** Whether `route` is the one `copyPresentedPages` keeps last in the presented outlet. */
function makesCopies(route: Route): boolean {
  return route.outlet === PRESENTED && route.canMatch?.[0] === copyThenMatch;
}

/**
 * Give a page its copy when a url names it in the presented outlet before `present()` has: a
 * launch link written with the outlet, a link while the app runs, a reload going back to it, or
 * the app's own `navigateByUrl` or `navigate`. The router matches every one of them, so a route
 * kept last in the outlet makes the copy, and only when no copy took the url.
 *
 * Put back as each navigation starts, since `resetConfig` gives the router routes without it. The
 * copies a reset kept are taken out then, as they were made from routes the router may no longer
 * have, and each page is copied again the next time it is presented. Once the router has matched a
 * url, each route of a page's copy gets the params it has in the page's tab, so a route above the
 * page never sees the page's value of a param they share.
 */
export function copyPresentedPages(): void {
  const router = inject(Router);
  const keep = () => {
    dropCopiesOfReset(router);
    if (router.config.some(makesCopies)) return;
    // Children, so routes read back from the router pass `resetConfig`'s checks. It has no page.
    router.config.push({ path: '**', outlet: PRESENTED, canMatch: [copyThenMatch], children: [] });
  };
  keep();
  // The router matches the routes it has as a navigation starts, after this event.
  const events = router.events.subscribe((event) => {
    if (event instanceof NavigationStart) keep();
    if (event instanceof RoutesRecognized) paramsAsInTab(event.state);
  });
  inject(DestroyRef).onDestroy(() => events.unsubscribe());
}

const ORDER = Symbol('order in the tab');

/** A page's copy in the presented outlet. */
type Copy = Route & { readonly [ORDER]: readonly number[] };

function orderOf(route: Route): readonly number[] | undefined {
  return (route as Partial<Copy>)[ORDER];
}

const copiedInto = new WeakMap<Router, Routes>();

function dropCopiesOfReset(router: Router): void {
  const config = router.config;
  if (copiedInto.get(router) === config) return;
  copiedInto.set(router, config);
  for (let at = config.length - 1; at >= 0; at--) {
    if (orderOf(config[at]!)) config.splice(at, 1);
  }
}

/**
 * The index of each route of `chain` among its siblings, from the root: the order the router tries
 * them in, as it takes the first route, depth first, that matches.
 */
async function orderIn(routes: Routes, chain: readonly Route[]): Promise<number[]> {
  const order: number[] = [];
  let siblings: Routes | undefined = routes;
  for (const route of chain) {
    order.push(siblings?.indexOf(route) ?? -1);
    const children = await followable(route);
    siblings = children === STOP ? undefined : children;
  }
  return order;
}

/** Whether routes at `order` are tried before routes at `other`. */
function comesBefore(order: readonly number[], other: readonly number[]): boolean {
  for (let i = 0; i < Math.min(order.length, other.length); i++) {
    if (order[i] !== other[i]) return order[i]! < other[i]!;
  }
  return order.length < other.length;
}

/** `url` without the page presented over it: where the app is, under the page. */
export function withoutPresented(router: Router, url: string): string {
  // A named outlet is written `(name:path)`, so a url without that has no page to take off.
  if (!url.includes(`${PRESENTED}:`)) return url;
  const tree = router.parseUrl(url);
  delete tree.root.children[PRESENTED];
  return router.serializeUrl(tree);
}

/**
 * Where `commands` lead with the presented page left behind, when one is up and the commands are
 * not a presentation themselves; null otherwise. A navigation from a presented page goes to its
 * url's own place, which the page is over: left up, it would hide where the app went.
 */
export function leavingPresented(
  router: Router,
  commands: readonly unknown[],
  extras: NavigationExtras,
): UrlTree | null {
  // A named outlet is written `(name:path)`, so a url without that has no page up.
  if (!router.url?.includes(`${PRESENTED}:`)) return null;
  const first = commands[0] as { outlets?: Record<string, unknown> } | undefined;
  if (first?.outlets && PRESENTED in first.outlets) return null;
  const tree = router.createUrlTree([...commands], extras);
  // Commands relative to the page itself, as a link inside it gives them, resolve inside the
  // presented outlet: where they lead is that path in its own place, not beside the page.
  const start = commands[0];
  const absolute = typeof start === 'string' && start.startsWith('/');
  const beside =
    !absolute && extras.relativeTo?.pathFromRoot.some((route) => route.outlet === PRESENTED)
      ? tree.root.children[PRESENTED]
      : undefined;
  if (beside) {
    const path = beside.segments.map((segment) => segment.path);
    const { queryParams, fragment } = tree;
    const own = router.createUrlTree(['/', ...path], {
      queryParams,
      fragment: fragment ?? undefined,
    });
    delete own.root.children[PRESENTED];
    return own;
  }
  delete tree.root.children[PRESENTED];
  return tree;
}
