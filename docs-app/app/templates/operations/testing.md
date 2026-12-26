# Testing

## Node

Use a store in memory. It passes the same contract as the database stores.

```ts
import { MemoryStore, createBenchdog } from '@benchdog-ts/core'

const store = new MemoryStore()
const flagsClient = createBenchdog({ store, environment: 'test', flags })
```

## Ember

`setupBenchdog` gives each test a Benchdog with the values that you give it, and no network.
`setFlag` changes one value in a test, and the templates render again.

The tests use [Harnessed](https://ember-workbench.dev/harnessed/guide/) harnesses and the
`@harnessed-ts/should` checks. Install them. Then import the checks one time in
`tests/test-helper.ts`:

```bash
pnpm add -D @harnessed-ts/core @harnessed-ts/ember @harnessed-ts/page @harnessed-ts/should \
  @testing-library/dom @testing-library/user-event
```

```ts
// tests/test-helper.ts
import '@harnessed-ts/should/register'
```

A `.should` check throws when it fails. It does not count as a QUnit assertion. Thus a test with
only `.should` checks must accept zero QUnit assertions. The
[test helper](https://github.com/ember-workbench/benchdog/blob/main/test-apps/ember/tests/test-helper.ts)
of the Benchdog test app shows one way to do this.

### A page harness

A page harness is one test object for each screen of your app. The example below defines the
checkout page and the home page:

```ts
// tests/pages.ts
import { Harness, role, testId } from '@harnessed-ts/core'
import { PageHarness } from '@harnessed-ts/page'

abstract class AppPage extends PageHarness {
  protected async waitForReady(): Promise<void> {
    await this.self.waitFor('visible')
  }

  async title(): Promise<string> {
    return this.elementBy(role('heading', { level: 1 })).text()
  }
}

export class CheckoutPage extends AppPage {
  override get path() {
    return '/checkout'
  }
}

export class HomePage extends AppPage {
  override get path() {
    return '/'
  }
}

// The app compiles legacy decorators, so a call sets each host and not `@Harness`.
Harness({ host: testId('checkout') })(CheckoutPage, undefined as never)
Harness({ host: testId('home') })(HomePage, undefined as never)
```

The acceptance test opens the page with the flag on, and with the flag off:

```ts
import { visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'
import { setFlag, setupBenchdog } from '@benchdog-ts/ember/test-support'
import { CheckoutPage, HomePage } from 'my-app/tests/pages'

module('Acceptance | checkout', function (hooks) {
  setupApplicationTest(hooks)
  setupBenchdog(hooks, { 'new-checkout': true })

  test('the new checkout', async function () {
    const checkout = new CheckoutPage(ember())
    await checkout.goto()
    await checkout.title().should.equal('New checkout')
  })

  test('the flag is off', async function () {
    setFlag('new-checkout', false)
    await visit('/checkout')
    const home = new HomePage(ember())
    await home.expectReady()
    await home.title().should.equal('Home')
    await new CheckoutPage(ember()).should.be.absent()
  })
})
```

### The toolbar harness

`ToolbarHarness` drives `<BenchdogToolbar>`. `flag(key)` gives the row of one flag:

```gts
import { render } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'
import { BenchdogToolbar } from '@benchdog-ts/ember/toolbar'
import { ToolbarHarness, setupBenchdog } from '@benchdog-ts/ember/test-support'

module('Integration | toolbar', function (hooks) {
  setupRenderingTest(hooks)
  setupBenchdog(hooks, { 'new-checkout': false, theme: 'ocean' })

  test('switches a flag with an override', async function () {
    await render(<template><BenchdogToolbar /></template>)
    const toolbar = new ToolbarHarness(ember())

    await toolbar.keys().should.eql(['new-checkout', 'theme'])
    await toolbar.flag('theme').value().should.equal('ocean')

    await toolbar.flag('new-checkout').toggle()
    await toolbar.flag('new-checkout').isOn().should.be.true()
    await toolbar.flag('new-checkout').isOverridden().should.be.true()

    await toolbar.clearOverrides()
    await toolbar.flag('new-checkout').isOn().should.be.false()
  })
})
```

| `ToolbarHarness`      | Does                                        |
| --------------------- | ------------------------------------------- |
| `keys()`              | The keys of the flags, in the toolbar order |
| `flag(key)`           | The row of one flag: a `ToolbarFlagHarness` |
| `canClearOverrides()` | `true` when there is an override to clear   |
| `clearOverrides()`    | Clicks "Clear overrides"                    |

| `ToolbarFlagHarness` | Does                                             |
| -------------------- | ------------------------------------------------ |
| `key()`              | The key of the flag                              |
| `value()`            | The value, with the overrides                    |
| `isBoolean()`        | `true` for a boolean flag                        |
| `isOn()`             | `true` when the switch of a boolean flag is on   |
| `isOverridden()`     | `true` when a local override sets the value      |
| `toggle()`           | Clicks the switch. The toolbar sets an override. |

`<Flag>` renders no element of its own, so it has no harness. Use the harness of the content
that it shows.

The [stories](https://ember-workbench.dev/benchdog/stories/) show each component, with its harness.

## Other front ends

The [browser client](/front-ends/browser-client.md) takes a `payload`, so a test needs no server.
`client.override(key, value)` changes one value.
