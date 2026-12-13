import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import { service } from '@ember/service'
import { waitForPromise } from '@ember/test-waiters'
import { modifier } from 'ember-modifier'

import type ApiService from '../services/api.ts'
import type { ReplayError } from '../services/api.ts'
import type SessionService from '../services/session.ts'

interface Linked {
  key: string
  /** One error for each issue, with the replay of the error. */
  issues: (ReplayError & { replayId: string })[]
  traces: number
  /** The first replay with a kept trace, for the link to the requests. */
  traceReplay: string
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/**
 * The issues and the traces of a session or a page load (console WI-11), from the errors and the
 * traces of each replay: `GET /observe/replays/:id/errors` and `/traces` (no new API, NFR-5).
 */
export default class ReplayLinked extends Component<{ Args: { replayIds: readonly string[] } }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @tracked linked: Linked | null = null

  /** The key of the replays: a string, so the load runs again only when the replays change. */
  get key() {
    return this.args.replayIds.join(' ')
  }

  load = modifier((_element: Element, [key]: [string]) => {
    const env = this.session.environment
    const ids = key.split(' ')
    void waitForPromise(
      Promise.all(
        ids.map(async id => {
          const [errors, traces] = await Promise.all([
            this.api.replayErrors(env, id).catch(() => [] as ReplayError[]),
            this.api.replayTraces(env, id).catch(() => [] as string[]),
          ])
          return { id, errors, traces }
        }),
      ).then(rows => {
        const issues = new Map<string, ReplayError & { replayId: string }>()
        for (const { id, errors } of rows)
          for (const e of errors)
            if (e.fingerprint && !issues.has(e.fingerprint)) issues.set(e.fingerprint, { ...e, replayId: id })
        this.linked = {
          key,
          issues: [...issues.values()],
          traces: rows.reduce((n, r) => n + r.traces.length, 0),
          traceReplay: rows.find(r => r.traces.length)?.id ?? '',
        }
      }),
    )
  })

  get current() {
    return this.linked?.key === this.key ? this.linked : null
  }

  <template>
    <section class="bd-replay-linked" aria-labelledby="bd-replay-linked-title" {{this.load this.key}}>
      <h3 class="bd-eyebrow" id="bd-replay-linked-title">Linked</h3>
      {{#if this.current}}
        <ul class="bd-plain-list" data-test-replay-linked>
          {{#each this.current.issues as |e|}}
            <li><LinkTo @route="issue" @model={{e.fingerprint}}>Issue: {{e.type}}: {{e.message}} ({{plural e.issueEvents "event"}})</LinkTo></li>
          {{/each}}
          {{#if this.current.traces}}
            <li><LinkTo @route="replay" @model={{this.current.traceReplay}} @query={{hash tab="network" t=null row=null at=null}}>{{plural this.current.traces "trace"}}</LinkTo></li>
          {{/if}}
          {{#unless this.current.issues.length}}
            {{#unless this.current.traces}}<li class="bd-muted">No issues and no traces.</li>{{/unless}}
          {{/unless}}
        </ul>
      {{/if}}
    </section>
  </template>
}
