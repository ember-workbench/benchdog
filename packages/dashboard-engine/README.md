# @benchdog-ts/dashboard-engine

The [Benchdog](https://ember-workbench.dev/benchdog/) dashboard as an Ember engine. Use it when your
own app is an Ember app, and the dashboard must be one of its pages. The browser loads the engine at
the first visit. For each other app, use the built files of
[`@benchdog-ts/dashboard`](https://www.npmjs.com/package/@benchdog-ts/dashboard).

## Mount it

You need `ember-source` `>=7.4.0 <7.7.0`, Vite, `@embroider/compat`, `@embroider/router` 4 and
`ember-resolver` 13.3 or later. The engine runs on
[`@veneer-ts/engines`](https://www.npmjs.com/package/@veneer-ts/engines), which is an early version.

1. Install the engine and the packages that it shares with your app:

   ```bash
   pnpm add @benchdog-ts/dashboard-engine @ember-joinery/ember @ember-formwright/ember \
     @ember-lattice/core @ember-lattice/ember @ember-lattice/theme
   ```

2. Mount it in `app/router.js`. The router must be the one of `@embroider/router`:

   ```js
   import EmberRouter from '@embroider/router'

   export default class Router extends EmberRouter {}

   Router.map(function () {
     this.mount('@benchdog-ts/dashboard-engine', { as: 'benchdog', path: '/benchdog' })
   })
   ```

3. Import the styles of the components in `app/app.js`, and give the engine its service:

   ```js
   import '@ember-joinery/ember/tokens.css'
   import '@ember-joinery/ember/joinery.css'
   import '@ember-formwright/ember/theme.css'
   import '@ember-lattice/theme/lattice.css'

   export default class App extends Application {
     engines = { benchdog: { dependencies: { services: ['benchdog-host'] } } }
   }
   ```

4. Write the service in `app/services/benchdog-host.ts`:

   ```ts
   import Service from '@ember/service'
   import type { BenchdogHost } from '@benchdog-ts/dashboard-engine/host'

   export default class BenchdogHostService extends Service implements BenchdogHost {
     readonly api = '/api/benchdog'
   }
   ```

| Field   | What it is                                                                                             |
| ------- | ------------------------------------------------------------------------------------------------------ |
| `api`   | The URL of the admin API, or its path in the host. No end slash.                                       |
| `fetch` | Optional. It sends each request to the API. Use it to open your sign-in page after a 401, for example. |

Use an admin API of the same version as the engine. The API decides who can read and write, as
for the built dashboard.

## The styles

The styles and the tokens go on the root element of the engine, `[data-benchdog-root]`. They do not
change the page of the host. While the dashboard is open, its full-screen shell (Joinery) sets the
background of `<html>` to the `--background` of the host.

The dashboard is as high as the window. When your app shows a bar above it, give the height of the
bar:

```css
[data-benchdog-root] {
  --bd-host-height: 48px;
}
```

The dashboard is dark when `<html>` has the class `dark`, as the Joinery components of your app.

## Limits

- The dashboard has query parameters, for example `q`, `sel`, `tab`, `chip`, `days`, `from` and `to`.
  The `application` controller of your app must not use the same names.
- The engine keeps its data when a person leaves it: the person, the role, the environment and the
  last selection. Load the page again at a sign-out.
- A page of the dashboard that does not exist gives an error to your app. Show it with an `error`
  template.
- The replay player brings the styles of rrweb. Their animations have the names `click` and
  `touch-click`, for the full page.
- Use one copy of Joinery, Formwright and Lattice in the app.
- While the dashboard is open, it uses the keys ⌘K (Ctrl+K), ⌘B (Ctrl+B), F6 and E on the full page.
- On a phone, a form and the menu cover the bars of the host.

## How it is built

The engine has no copy of the code. `rollup.config.mjs` builds it from the source of the dashboard
(`apps/dashboard/app`), with the root element in `src/templates/application.gts`. `host/` is a host
app that mounts the engine behind a path. `pnpm --filter dashboard-engine-host test` checks it on the
real admin API.
