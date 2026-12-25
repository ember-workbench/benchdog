import type { TOC } from '@ember/component/template-only'
import { LinkTo } from '@ember/routing'

/** A link to the page of each flag. The block shows when there is no flag. */
const FlagLinks: TOC<{ Args: { keys: readonly string[] }; Blocks: { default: [] } }> = <template>
  {{#each @keys as |key|}}
    <LinkTo class="bd-flag-key" @route="flag" @model={{key}}>{{key}}</LinkTo>
  {{else}}
    {{yield}}
  {{/each}}
</template>

export default FlagLinks
