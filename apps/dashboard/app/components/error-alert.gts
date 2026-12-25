import type { TOC } from '@ember/component/template-only'
import { Alert } from '@ember-joinery/ember'

/** The message of a write or a read that failed. An empty text shows nothing. */
const ErrorAlert: TOC<{ Element: HTMLElement; Args: { error: string } }> = <template>
  {{#if @error}}<Alert @variant="destructive" ...attributes as |a|><a.Description>{{@error}}</a.Description></Alert>{{/if}}
</template>

export default ErrorAlert
