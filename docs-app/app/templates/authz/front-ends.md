# Authz in the front end

The server makes the decisions for the page with `decisionsFor(authz, principal, checks)`, and
sends them as a `DecisionsPayload`. The front end only reads them. A missing decision is no. The
UI never enforces: the server checks each request again.

## Ember

Add `app/services/authz.ts` with `export { default } from '@benchdog-ts/ember/services/authz'`.
The service reads the decisions from `<script type="application/json" id="benchdog-authz">`.

```gts
import { Button } from '@ember-joinery/ember'
import { Can, can } from '@benchdog-ts/ember/authz'

<template>
  {{#if (can "void" "invoice" @invoice.id)}}<Button>Void</Button>{{/if}}
  <Can @action="read" @kind="report">
    <:default><Report /></:default>
    <:else><p>Ask an admin for access.</p></:else>
  </Can>
</template>
```

For sign-in, the router guard, `canVisit` and the data layer, see
[Ember router and session](ember-router.md).

`<MemberList>` in `@benchdog-ts/ember/authz/member-list` lists the members of a tenant and
changes their roles, on the Authz admin routes. It uses [Joinery](https://ember-workbench.dev/joinery/)
(`@ember-joinery/ember`), so install Joinery to use it.

## React, Vue and Svelte

Make one `AuthzClient` from the payload (`new AuthzClient(payload)`), then:

- React: `<AuthzProvider client={client}>`, `useCan(action, kind, id?)`, `usePrincipal()` and
  `<Can>`.
- Vue: `app.use(createAuthzPlugin(client))`, `useCan`, `usePrincipal` and `<Can>`.
- Svelte: the `can` and `principal` stores.

`@benchdog-ts/authz-elements` has a member list and a role picker for React apps, and the
framework-free `ElementsClient`.
