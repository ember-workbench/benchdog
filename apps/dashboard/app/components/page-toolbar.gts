import type { TOC } from '@ember/component/template-only'

/**
 * The one-line header of a page (FR-10 of the console workspace PRD): the title (the `<h1>`), a
 * short sub text, and the actions of the page at the right.
 *
 *   <PageToolbar @title="Flags" @sub="6 in production">
 *     <LinkTo @route="new-flag" class={{buttonClass}}>New flag</LinkTo>
 *   </PageToolbar>
 *
 * The sub text gets a `·` before it. The `sub` block takes markup in place of `@sub`. The `crumb`
 * block goes before the title: the link to the parent page, such as "Issues /".
 */
const PageToolbar: TOC<{
  Element: HTMLElement
  Args: { title: string; sub?: string }
  Blocks: { default: []; sub: []; crumb: [] }
}> = <template>
  <header class="bd-page-toolbar" data-test-page-toolbar ...attributes>
    {{#if (has-block "crumb")}}
      <span class="bd-page-toolbar-crumb">{{yield to="crumb"}} <span aria-hidden="true">/</span></span>
    {{/if}}
    <h1 class="bd-page-toolbar-title">{{@title}}</h1>
    {{#if (has-block "sub")}}
      <span class="bd-page-toolbar-sub" data-test-page-toolbar-sub>{{yield to="sub"}}</span>
    {{else if @sub}}
      <span class="bd-page-toolbar-sub" data-test-page-toolbar-sub>· {{@sub}}</span>
    {{/if}}
    {{#if (has-block)}}
      <div class="bd-page-toolbar-actions" data-test-page-toolbar-actions>{{yield}}</div>
    {{/if}}
  </header>
</template>

export default PageToolbar
