# Ember

The `benchdog` service reads `ENV.benchdog` and the payload in the page. Templates render again
when a value changes.

```gts
import { Flag, enabled, flagValue } from '@benchdog-ts/ember'

<template>
  {{#if (enabled "dark-mode")}}...{{/if}}
  <p class={{flagValue "theme" "classic"}}>...</p>
  <Flag @key="new-checkout">
    <:default><NewCheckout /></:default>
    <:off><OldCheckout /></:off>
  </Flag>
</template>
```

With no `<:off>` block, put the content directly inside `<Flag>`.

## Routes

Send the user to another route when a flag is off. `requireFlag` waits for the first payload.

```ts
import { requireFlag } from '@benchdog-ts/ember'

export default class CheckoutRoute extends Route {
  async beforeModel() {
    await requireFlag(this, 'new-checkout', 'index')
  }
}
```

## The toolbar

In development, `<BenchdogToolbar />` switches flags with local overrides. Import it from
`@benchdog-ts/ember/toolbar`. It uses [Joinery](https://ember-workbench.dev/joinery/)
(`@ember-joinery/ember`), so install Joinery to use it.

## Types

Add your flags to `BenchdogRegistry`. Then the helpers, `<Flag>` and `requireFlag` check the keys.

```ts
declare module '@benchdog-ts/ember' {
  interface BenchdogRegistry {
    flags: typeof flags
  }
}
```

Tests are on the [tests](/operations/testing.md) page.
