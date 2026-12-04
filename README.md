# Angular Native

<!-- prettier-ignore-start -->
<!-- ALL-CONTRIBUTORS-BADGE:START - Do not remove or modify this section -->
[![All Contributors](https://img.shields.io/badge/all_contributors-22-orange.svg?style=flat-square)](#contributors-)
<!-- ALL-CONTRIBUTORS-BADGE:END -->
<!-- prettier-ignore-end -->

**Angular apps, rendered as real native iOS and Android views.**

Angular Native renders Angular components straight onto React Native's Fabric renderer, so a
`<view>` is a `UIView` on iOS and an `android.view.View` on Android, and React is never in the render
path. You write standalone components, signals, Signal Forms and `@angular/router` routes as you
would for the web, then create, run, hot reload and ship the app with Expo.

```sh
npx create-expo-app@latest my-app --template @ng-native/template
cd my-app && npx expo start
```

Scan the QR code with Expo Go, or press `i` or `a` for a simulator.

## A component

```ts
import { Component, signal } from '@angular/core';
import { Pressable, SafeAreaProvider, SafeAreaView, Text } from '@ng-native/components';

@Component({
  selector: 'app-root',
  imports: [Pressable, SafeAreaProvider, SafeAreaView, Text],
  template: `
    <safe-area-provider>
      <safe-area-view class="screen">
        <text class="title">Angular, natively</text>
        <pressable accessibilityRole="button" class="button" (press)="count.set(count() + 1)">
          <text class="label">Tapped {{ count() }} times</text>
        </pressable>
      </safe-area-view>
    </safe-area-provider>
  `,
  styles: `
    :host {
      flex: 1;
    }
    .screen {
      flex: 1;
      justify-content: center;
      gap: 12px;
      padding: 24px;
    }
    .title {
      font-size: 28px;
      font-weight: 700;
    }
    .button {
      padding: 14px;
      border-radius: 10px;
      background-color: #3b6ef5;
      align-items: center;
    }
    .button:active {
      opacity: 0.8;
    }
    .label {
      color: white;
      font-weight: 600;
    }
  `,
})
export class App {
  protected readonly count = signal(0);
}
```

Elements are Angular components imported like any other, with lowercase names. Stylesheets compile
to native styles at build time.

## Features

- **Native rendering.** An incremental renderer commits only what changed to Fabric, with native
  text, images, scroll views, virtual and section lists, text inputs, switches, modals and gestures.
- **CSS and Tailwind.** Component stylesheets, CSS variables, media queries, dark mode,
  transitions and `@keyframes`, plus a Tailwind preset with `ios:` and `android:` variants.
- **Native navigation.** `@angular/router` over native stacks, tabs, headers, modals and sheets,
  with guards, resolvers, lazy routes and deep links.
- **Forms.** Signal Forms bound to native controls.
- **Expo modules as Angular services.** Camera, location, notifications, secure storage, the file
  system, SQLite, biometrics, maps, haptics and more, injected like any other service.
- **Animation.** `animate.enter` and `animate.leave`, CSS transitions, `Animated` and Reanimated
  worklets.
- **Testing.** A Testing Library API that runs components in Node against a fake Fabric, with no
  simulator.
- **Fits existing workspaces.** Generators for the Angular CLI (`ng add @ng-native/schematics`) and
  Nx (`nx add @ng-native/nx`).
- **The web too.** `@ng-native/web` renders the same components to the DOM.

## Documentation

- [Getting started](https://ng-native.com/guide/getting-started)
- [Adding it to an existing app](https://ng-native.com/guide/manual-setup)
- [Theming and Tailwind](https://ng-native.com/guide/theming)
- [Build a form](https://ng-native.com/guide/forms)
- [Deployment](https://ng-native.com/guide/deployment)
- [How it compares](https://ng-native.com/guide/comparison)
- [Known limitations](https://ng-native.com/guide/limitations)
- [Architecture](docs/ARCHITECTURE.md)

The [examples](examples) are complete apps: a bank (`wallet`), a habit tracker (`habits`), a music
player (`music`), a run tracker with maps (`runs`), a notes app (`notes`) and a showroom of
Analog's file-based routing (`analog`).

## Packages

| Package                         | What it provides                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------- |
| `@ng-native/platform`           | `mount()`, the Angular renderer, and `HttpClient` for React Native.                |
| `@ng-native/components`         | The elements: views, text, images, lists, inputs, pressables, gestures, animation. |
| `@ng-native/router`             | Native stack and tab navigation over `@angular/router`.                            |
| `@ng-native/device`             | Keyboard, screen, color scheme, app state, accessibility, deep links and more.     |
| `@ng-native/expo`               | Expo's modules as Angular services and directives.                                 |
| `@ng-native/firebase-messaging` | The Firebase Installation ID, registered with FCM for push.                        |
| `@ng-native/icons`              | `<ng-icon>` with the `@ng-icons` sets, drawn as native SVG.                        |
| `@ng-native/analog`             | Analog's file-based pages, routed on a native stack.                               |
| `@ng-native/metro`              | The Metro preset: the Angular compiler, the CSS compiler and hot reload.           |
| `@ng-native/tailwind`           | The Tailwind preset and its platform variants.                                     |
| `@ng-native/nativescript`       | Every iOS and Android API from TypeScript, and UIKit views, through NativeScript.  |
| `@ng-native/testing`            | Testing Library for Angular Native, running in Node.                               |
| `@ng-native/web`                | A DOM renderer for the same components, with a Vite preset.                        |
| `@ng-native/schematics`         | `ng add` and `ng generate` for Angular CLI workspaces.                             |
| `@ng-native/nx`                 | `nx add` and an app generator for Nx workspaces.                                   |
| `@ng-native/migrate`            | The migrations that update an app to a new release.                                |
| `@ng-native/fabric`             | The framework-agnostic retained tree and commit engine the renderer is built on.   |

## Requirements

Angular 22, and Expo SDK 57 or 58 (React Native 0.86 or 0.88) with the New Architecture, on Node
22.18 or later. The template starts on SDK 58.

## Status

Angular Native is in alpha, so APIs can change between `0.x` releases. The [known limitations](https://ng-native.com/guide/limitations) list
every gap with its workaround.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setting up the workspace, running the tests and what a
pull request needs. Report a vulnerability privately, as [SECURITY.md](SECURITY.md) describes.
Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)

Angular Native is an independent open-source project. It is not affiliated with or endorsed by
Google, the Angular team or Expo. Angular is a trademark of Google LLC.

## Contributors ✨

Thanks goes to these wonderful people:

<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<!-- markdownlint-disable -->
<table>
  <tbody>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/ashley-hunter"><img src="https://avatars.githubusercontent.com/u/20795331?v=4&size=100" width="100px" height="100px" alt="Ashley Hunter"/><br /><sub><b>Ashley Hunter</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=ashley-hunter" title="Code">💻</a> <a href="https://github.com/coralogix/ng-native/commits?author=ashley-hunter" title="Documentation">📖</a> <a href="#maintenance-ashley-hunter" title="Maintenance">🚧</a> <a href="#infra-ashley-hunter" title="Infrastructure (Hosting, Build-Tools, etc)">🚇</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://erkamyaman.dev"><img src="https://avatars.githubusercontent.com/u/88717125?v=4&size=100" width="100px" height="100px" alt="erKam"/><br /><sub><b>erKam</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=erkamyaman" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://nartc.me"><img src="https://avatars.githubusercontent.com/u/25516557?v=4&size=100" width="100px" height="100px" alt="Chau Tran"/><br /><sub><b>Chau Tran</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=nartc" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://sthlabs.net"><img src="https://avatars.githubusercontent.com/u/40219645?v=4&size=100" width="100px" height="100px" alt="Stavros Thalassinos"/><br /><sub><b>Stavros Thalassinos</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=stavthal" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="http://luisdavidlopera.com"><img src="https://avatars.githubusercontent.com/u/89866878?v=4&size=100" width="100px" height="100px" alt="Luis David Lopera"/><br /><sub><b>Luis David Lopera</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=luisdlopera" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://ajitpanigrahi.com"><img src="https://avatars.githubusercontent.com/u/19947758?v=4&size=100" width="100px" height="100px" alt="Ajit Panigrahi"/><br /><sub><b>Ajit Panigrahi</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=ajitzero" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/anthonyjuarezsolis"><img src="https://avatars.githubusercontent.com/u/38568593?v=4&size=100" width="100px" height="100px" alt="Anthony"/><br /><sub><b>Anthony</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=anthonyjuarezsolis" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/boluwatifee4"><img src="https://avatars.githubusercontent.com/u/87859583?v=4&size=100" width="100px" height="100px" alt="Ola Boluwatife"/><br /><sub><b>Ola Boluwatife</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=boluwatifee4" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="http://hangell.org/"><img src="https://avatars.githubusercontent.com/u/53544561?v=4&size=100" width="100px" height="100px" alt="Hangell"/><br /><sub><b>Hangell</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=Hangell" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://luna-lab.mywire.org/"><img src="https://avatars.githubusercontent.com/u/275556969?v=4&size=100" width="100px" height="100px" alt="lunar-me"/><br /><sub><b>lunar-me</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=lunar-me" title="Documentation">📖</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://www.linkedin.com/in/gabesilvadev/"><img src="https://avatars.githubusercontent.com/u/96894950?v=4&size=100" width="100px" height="100px" alt="Gabriel Silva"/><br /><sub><b>Gabriel Silva</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=GabeSilvaDev" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/Emanuel-Hosu"><img src="https://avatars.githubusercontent.com/u/131873705?v=4&size=100" width="100px" height="100px" alt="Emanuel Hosu"/><br /><sub><b>Emanuel Hosu</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=Emanuel-Hosu" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/WassimAarab08"><img src="https://avatars.githubusercontent.com/u/132829535?v=4&size=100" width="100px" height="100px" alt="Wassim Aarab"/><br /><sub><b>Wassim Aarab</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=WassimAarab08" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/shaharkazaz"><img src="https://avatars.githubusercontent.com/u/17194830?v=4&size=100" width="100px" height="100px" alt="Shahar Kazaz"/><br /><sub><b>Shahar Kazaz</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=shaharkazaz" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="https://nstudio.io"><img src="https://avatars.githubusercontent.com/u/457187?v=4&size=100" width="100px" height="100px" alt="Nathan Walker"/><br /><sub><b>Nathan Walker</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=NathanWalker" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/medbenmakhlouf"><img src="https://avatars.githubusercontent.com/u/13701406?v=4&size=100" width="100px" height="100px" alt="Mohamed Ben Makhlouf"/><br /><sub><b>Mohamed Ben Makhlouf</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=medbenmakhlouf" title="Documentation">📖</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/Knat-Dev"><img src="https://avatars.githubusercontent.com/u/42738259?v=4&size=100" width="100px" height="100px" alt="Dor Peled"/><br /><sub><b>Dor Peled</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=Knat-Dev" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://robingenz.dev"><img src="https://avatars.githubusercontent.com/u/13857929?v=4&size=100" width="100px" height="100px" alt="Robin Genz"/><br /><sub><b>Robin Genz</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=robingenz" title="Documentation">📖</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://www.p4ck3tz.com"><img src="https://avatars.githubusercontent.com/u/174056391?v=4&size=100" width="100px" height="100px" alt="Frank Kuhn"/><br /><sub><b>Frank Kuhn</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=phr4nky" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://waterplea.com"><img src="https://avatars.githubusercontent.com/u/11832552?v=4&size=100" width="100px" height="100px" alt="Alex Inkin"/><br /><sub><b>Alex Inkin</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=waterplea" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/gili-yaniv"><img src="https://avatars.githubusercontent.com/u/175101014?v=4&size=100" width="100px" height="100px" alt="Gili Yaniv"/><br /><sub><b>Gili Yaniv</b></sub></a><br /><a href="https://github.com/coralogix/ng-native/commits?author=gili-yaniv" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="https://francesco-agnoletto.com/"><img src="https://avatars.githubusercontent.com/u/11630180?v=4&size=100" width="100px" height="100px" alt="Francesco Agnoletto"/><br /><sub><b>Francesco Agnoletto</b></sub></a><br /><a href="#infra-francesco-agnoletto" title="Infrastructure (Hosting, Build-Tools, etc)">🚇</a></td>
    </tr>
  </tbody>
</table>

<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->

<!-- ALL-CONTRIBUTORS-LIST:END -->

This project follows the [all-contributors](https://github.com/all-contributors/all-contributors) specification. Contributions of any kind welcome!
