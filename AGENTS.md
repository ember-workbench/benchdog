# Benchdog

Contributor guide: [CONTRIBUTING.md](CONTRIBUTING.md). The gates are in its "The gate" section.
Run them. Do not assume them.

The plan and each design decision are in the PRD page
`docs/prd/2026-12-01-benchdog-plan/index.html`. Each phase is one PR, with TDD. Do not reopen a
decision that the plan records without a question to Joe. If a prototype shows that a decision
is wrong, say so, and record the change in the plan (see "Plans and decisions").

Host-app RBAC, ABAC and user management (Authz) have their own plan in
[AUTHZ_PLAN.md](AUTHZ_PLAN.md). A remote Claude Code session builds its phases. The rules for that
session are in its "Remote execution" section.

The specification, the PRD page `docs/prd/2026-12-01-benchdog-spec/index.html`, is the source of
truth for evaluation. The TypeScript, Ruby and Python cores must pass the same vectors in
`spec/vectors/`. A change to the spec needs a change to `spec/VERSION`, the vectors and each
core in the same PR.

## Skillsaw

When working in this repository, use the Skillsaw skills that apply to your task.

## Plans and decisions

The plan and the specification are skillsaw pages: one HTML file for each, and the HTML is the
source. They are on the site at https://ember-workbench.dev/benchdog/docs/index.html, the knowledge
base. Do not write a new plan, spec or ADR in Markdown.

- To change the plan or the spec: edit the section of the page, add a row to its changelog, then
  run `npx @skillsaw/cli prd build <file>` and `npx @skillsaw/cli tree build`.
- A new decision: `npx @skillsaw/cli adr new <slug> --title "<Decision>" --owner "<Deciders>" --prd docs/prd/2026-12-01-benchdog-plan`.
- Do not edit `docs/prd/index.html`, `docs/index.html` or `docs/*/_assets/`: the CLI writes
  them. `docs/tree.json` places the pages in the knowledge base (the spec is under the plan).
  Its `up` link goes to the Ember Workbench knowledge base.
- The pages came from `BENCHDOG_PLAN.md` and `spec/SPEC.md` and keep their text. A section that
  the Markdown file did not have says "Not recorded in the original plan", so `prd check`
  reports those sections. The section numbers of the spec (for example "SPEC section 5.3" in
  the code) are the same.

Pushes to `joegaudet/benchdog` use the `joegaudet` token over HTTPS (the SSH key belongs to
another account):

```bash
TOK=$(gh auth token --user joegaudet)
git -c credential.helper= -c "credential.helper=!f(){ echo username=x-access-token; echo password=$TOK; }; f" push origin <branch>
```

## Prose

Write the site and the guide at about 80% strictness to ASD-STE100 Simplified Technical English:

- Use the active voice. Use the imperative for instructions.
- Use simple, common words: "use", not "utilize"; "show", not "display".
- Keep each sentence under 20 words. Put one action in each sentence.
- Remove fluff, filler adjectives, jokes and ambiguity. Write "do not", not "don't".

Code, commands, identifiers, quoted text and the UI copy of examples stay as they are.
