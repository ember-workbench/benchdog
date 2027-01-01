import { LinkTo } from '@ember/routing'
import { Alert, Button } from '@ember-joinery/ember'

// `#probe` has an element for each global style of the dashboard. It stays on the page beside the
// engine: test.mjs checks that the engine does not change one of them.

<template>
  <header class='host-header'>
    <LinkTo @route='index' id='home'>Host</LinkTo>
  </header>
  <div class='host-row'>
    <nav class='host-rail'>
      <LinkTo @route='benchdog' id='open'>B</LinkTo>
    </nav>
    <div class='host-page'>{{outlet}}</div>
  </div>
  <footer id='probe'>
    <h1>About the host</h1>
    <h2>A heading</h2>
    <h3>A small heading</h3>
    <p>A <a href='#link'>link</a> in a sentence.</p>
    <a href='#button' class='jn-button jn-button-variant-outline'>A link as a button</a>
    <Button>A button</Button>
    <Alert as |alert|><alert.Title>An alert</alert.Title></Alert>
    <label class='fw-label' for='field'>A field</label>
    <input id='field' class='fw-input' />
    <textarea class='fw-textarea' aria-label='A text'></textarea>
    <button type='button' class='fw-button--submit'>Save</button>
    <table><tbody><tr data-selected><td>A row</td></tr></tbody></table>
  </footer>
</template>
