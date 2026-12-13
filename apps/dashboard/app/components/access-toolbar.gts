import type { TOC } from '@ember/component/template-only'
import { LinkTo } from '@ember/routing'

import PageToolbar from './page-toolbar.gts'

/**
 * The toolbar of the Access pages (A-T5 of the console workspace canvas): the title, and the
 * sections as a segmented control at the right. Each section puts it first in its list, so the
 * inspector runs the full height beside it.
 */
const AccessToolbar: TOC<{ Args: object }> = <template>
  <PageToolbar @title="Access" @sub="roles, grants and decisions of your app · your server enforces them">
    <nav class="bd-segmented" aria-label="Access sections">
      <LinkTo @route="access.users" data-test-tab-users>Users</LinkTo>
      <LinkTo @route="access.roles" data-test-tab-roles>Roles</LinkTo>
      <LinkTo @route="access.grants" data-test-tab-grants>Grants</LinkTo>
      <LinkTo @route="access.explain" data-test-tab-explain>Explain</LinkTo>
    </nav>
  </PageToolbar>
</template>

export default AccessToolbar
