import type { TOC } from '@ember/component/template-only'

/**
 * The one-line header of a page (FR-10 of the console workspace PRD): the title (the `<h1>`), a
 * short sub text, and the actions of the page at the right.
 *
 *   <PageToolbar @title="Flags" @sub="6 in production">
 *     <LinkTo @route="new-flag" class={{buttonClass}}>New flag</LinkTo>
 *   </PageToolbar>
 *
 * Each page has it, at the same height (52 px) and with the same title (16 px). A long title or sub
 * text ends with an ellipsis, so the toolbar keeps its one line.
 *
 * The `sub` block takes markup in place of `@sub`. On a phone the sub text does not show. With
 * `@keepSub` it goes on a line of its own there: a state that the page shows only here. The `crumb`
 * block goes before the title: the link to the parent page, such as "Issues /".
 */
const PageToolbar: TOC<{
  Element: HTMLElement
  Args: { title: string; sub?: string; keepSub?: boolean }
  Blocks: { default: []; sub: []; crumb: [] }
}> = <template>
  <header class="bd-page-toolbar" data-keep-sub={{if @keepSub "true"}} data-test-page-toolbar ...attributes>
    {{#if (has-block "crumb")}}
      <span class="bd-page-toolbar-crumb">{{yield to="crumb"}} <span aria-hidden="true">/</span></span>
    {{/if}}
    <h1 class="bd-page-toolbar-title" title={{@title}}>{{@title}}</h1>
    {{#if (has-block "sub")}}
      <span class="bd-page-toolbar-sub" data-test-page-toolbar-sub>{{yield to="sub"}}</span>
    {{else if @sub}}
      <span class="bd-page-toolbar-sub" title={{@sub}} data-test-page-toolbar-sub>{{@sub}}</span>
    {{/if}}
    {{#if (has-block)}}
      <div class="bd-page-toolbar-actions" data-test-page-toolbar-actions>{{yield}}</div>
    {{/if}}
  </header>
</template>

export default PageToolbar
