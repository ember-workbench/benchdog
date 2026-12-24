import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import { service } from '@ember/service'
import { waitForPromise } from '@ember/test-waiters'
import { modifier } from 'ember-modifier'
import type { CodeFrame } from '@benchdog-ts/core'

import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

const plus = (a: number, b: number) => a + b
const eq = (a: unknown, b: unknown) => a === b
const text = (n: unknown) => String(n ?? '')

/**
 * The top frame of the newest event of an issue (console WI-11): the first frame of the app, its
 * code lines when the source map has them, and a link to the code view. It loads the newest event
 * from `GET /observe/issues/:fingerprint` (no new API field, NFR-5).
 */
export default class IssueTopFrame extends Component<{ Args: { fingerprint: string } }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @tracked loaded: { fingerprint: string; frame: CodeFrame | null } | null = null

  load = modifier((_element: Element, [fingerprint]: [string]) => {
    const done = (frame: CodeFrame | null) => (this.loaded = { fingerprint, frame })
    void waitForPromise(
      this.api
        .issue(this.session.environment, fingerprint, 1)
        .then(({ events }) => {
          const frames = events[0]?.frames ?? []
          done(frames.find(f => f.inApp) ?? frames[0] ?? null)
        })
        .catch(() => done(null)),
    )
  })

  /** The frame of this issue: `undefined` while it loads, `null` with no frame. */
  get frame() {
    return this.loaded?.fingerprint === this.args.fingerprint ? this.loaded.frame : undefined
  }

  <template>
    <section class="bd-top-frame" aria-labelledby="bd-top-frame-title" {{this.load @fingerprint}}>
      <h3 class="bd-eyebrow" id="bd-top-frame-title">Top frame</h3>
      {{#if this.frame}}
        <div class="bd-top-frame-code bd-mono" data-test-top-frame>
          <p>{{this.frame.file}}:{{this.frame.line}}{{#if this.frame.function}} <span class="bd-muted">{{this.frame.function}}</span>{{/if}}</p>
          {{#if this.frame.context}}
            <ol class="bd-top-frame-lines" start={{this.frame.context.start}}>
              {{#each this.frame.context.lines as |line i|}}
                <li data-hit={{if (eq (plus this.frame.context.start i) this.frame.context.hit) "true"}}>{{line}}</li>
              {{/each}}
            </ol>
          {{/if}}
        </div>
        {{#if this.frame.file}}
          <LinkTo @route="code" @query={{hash file=this.frame.file line=(text this.frame.line)}}>Open in the code view</LinkTo>
        {{/if}}
      {{else if (eq this.frame null)}}
        <p class="bd-muted" data-test-no-top-frame>The newest event has no stack frames.</p>
      {{/if}}
    </section>
  </template>
}
