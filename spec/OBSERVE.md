# Benchdog Observe specification

Version 0.7. The version is also in `OBSERVE_VERSION`. Each core has an `OBSERVE_VERSION`
constant, and a test checks it against that file.

This file is the source of truth for the rules of Benchdog Observe that more than one language
must apply in the same way. The TypeScript, Ruby and Python cores must agree with it. The shared
vectors in `vectors/observe/` are the test of that agreement.

This spec stays at 0.x until Observe 1.0. Before 1.0, a change can change a result. Each change
needs a new version, new vectors, and a change to all three cores in the same PR.

The words MUST, MUST NOT and MAY have the meanings in RFC 2119. The spec page
`docs/prd/2026-12-01-benchdog-spec/index.html` (SPEC) is the flag spec. This
file uses its terms (actor, flag, variation) and its canonical JSON (SPEC section 8).

## 1. Typed events

An analytics event has a name and a JSON object of properties. The app declares its events in
one file, `benchdog.events.json`, in the app repo. `schema/events.schema.json` is the JSON Schema
of that file.

```json
{
  "events": {
    "checkout.completed": {
      "description": "The user paid for an order.",
      "properties": {
        "order_id": { "type": "string" },
        "total": { "type": "number" },
        "items": { "type": "array", "items": { "type": "integer" } },
        "plan": { "enum": ["free", "pro"] },
        "coupon": { "type": ["string", "null"] }
      },
      "required": ["order_id", "total"],
      "additionalProperties": false
    }
  }
}
```

### 1.1 The schema subset

Each event is a schema for its properties object. A schema is a subset of JSON Schema 2020-12.
It can have only these keywords:

| Keyword                | Value                                            | Meaning                                            |
| ---------------------- | ------------------------------------------------ | -------------------------------------------------- |
| `type`                 | a type name, or an array of type names           | The value MUST have one of these types.            |
| `enum`                 | an array of strings, numbers, booleans and nulls | The value MUST be equal to one of the items.       |
| `properties`           | an object of schemas                             | The schema for each named property of an object.   |
| `required`             | an array of strings                              | These properties MUST be in the object.            |
| `additionalProperties` | a boolean                                        | `false`: an object MUST NOT have other properties. |
| `items`                | a schema                                         | The schema for each item of an array.              |
| `description`          | a string                                         | Text for people. It has no effect on validation.   |

The type names are `string`, `number`, `integer`, `boolean`, `null`, `array` and `object`.

- `number` is a JSON number. `integer` is a number with no fraction part, so `1.0` is an
  integer. A boolean is never a number.
- `enum` uses JSON equality: the same JSON type and the same value. Numbers are equal when their
  values are equal (`1` and `1.0`).
- `additionalProperties` is `true` when it is not there, as in JSON Schema.
- An event schema is always an object schema. It does not need `"type": "object"`.

Each result of this subset is the same as the result of a full JSON Schema validator.

### 1.2 Validation

`validateEvent(schema, name, properties)` checks one event against the events file. The result is
`{ "valid": true }`, or `{ "valid": false, "errors": [...] }`. Each error is
`{ "path": <JSON Pointer>, "code": <code> }`.

1. If `events` has no key `name`, the result has one error, `{ "path": "", "code":
"UNKNOWN_EVENT" }`. Stop.
2. Check `properties` against the event schema at path `""`.

To check a value against a schema at a path:

1. If the schema has `type`, and the value has none of its types, add a `TYPE` error at the path.
   Stop.
2. If the schema has `enum`, and no item is equal to the value, add an `ENUM` error at the path.
   Stop.
3. If the value is an object (or the schema is an event schema and the value is not an object,
   which step 1 gives as a `TYPE` error at `""`):
   - For each name in `required` that the object does not have, add a `REQUIRED` error at
     `path + "/" + name`.
   - For each property of the object: if `properties` has its name, check the property value
     against that schema at `path + "/" + name`. Else, if `additionalProperties` is `false`, add
     an `ADDITIONAL` error at `path + "/" + name`.
4. If the value is an array and the schema has `items`, check each item at `path + "/" + index`
   (from 0).

A name in a path is escaped as RFC 6901 says: `~` becomes `~0`, and `/` becomes `~1`.

The `errors` array is sorted by `path`, then by `code`, in UTF-16 code unit order (as for the keys
of canonical JSON).

The ingest refuses an event that is not valid, and counts it as a reject (Phase 21).

## 2. Exposure dedupe

An exposure records that an actor saw a variation of a flag. Each SDK logs an exposure on a flag
evaluation. To keep the counts correct, it logs one exposure for each actor, flag and session.

An evaluation, for this rule, is `{ "actor": <id or null>, "flag": <key>, "session": <id or
null>, "variation": <key or null> }`.

- `session` is the session ID of the browser SDK. A backend has no session, so it gives `null`.
- The dedupe key is the canonical JSON of `[actor, flag, session]`. A plain join with `:` is not
  correct, because actor IDs contain `:`.

`shouldExpose(seen, evaluation)` returns a boolean. `seen` is a set of keys. It starts empty.

1. If `actor` is `null`, return `false`. With no actor there is no exposure. In the cookieless
   mode (section 3) there is no actor.
2. If `variation` is `null`, return `false`. An evaluation that gave an error has no variation.
3. If `seen` has the key, return `false`.
4. Add the key to `seen`, and return `true`.

A second evaluation for the same actor, flag and session does not log again, also when its
variation is different. The experiment analysis finds an actor with two variations from the
exposure data of each session.

### 2.1 The exposure event

An exposure goes out as an event record (section 8) with the name `feature_flag.evaluation` and
the properties `feature_flag.key` (the flag) and `feature_flag.result.variant` (the variation).
These are the names of the OTel semantic conventions for feature flags. The unit of an
experiment (section 10) is `user.id`, else `benchdog.anonymous_id`.

shortcut: `seen` is in memory and has no size limit. An SDK MAY forget keys to limit memory. Then
it logs a key again, and the ingest removes the copy with the same key. Upgrade to a bounded set
when the RUM core (Phase 24) has a memory budget.

## 3. Consent

The front-end SDKs have a headless consent service. It holds the choice of the user for four
categories:

| Category    | Default before a choice | Meaning                                                     |
| ----------- | ----------------------- | ----------------------------------------------------------- |
| `necessary` | granted                 | Data that the app needs to work. The user cannot refuse it. |
| `analytics` | refused                 | Product analytics, experiments, traces and logs.            |
| `replay`    | refused                 | Session replay.                                             |
| `marketing` | refused                 | Data for advertisement (Google Consent Mode `ad_*`).        |

The consent state is `{ "choice": null | { "analytics": bool, "replay": bool, "marketing": bool },
"gpc": bool }`.

- `choice` is `null` until the user makes a choice. A category that is not in `choice` is
  refused.
- `gpc` is `true` when the browser sends Global Privacy Control (`Sec-GPC: 1` or
  `navigator.globalPrivacyControl`). GPC refuses `marketing`, whatever the choice is (CCPA and
  CPRA "do not sell or share").

### 3.1 What each category lets through

`consentDecision(state, kind)` gives `full`, `anonymous` or `drop` for one kind of record.

| Kind                                           | Needs                     | Else        |
| ---------------------------------------------- | ------------------------- | ----------- |
| `consent` (the consent log record)             | nothing (`necessary`)     |             |
| `page_view`, `web_vital`, `error`              | `analytics`               | `anonymous` |
| `event`, `exposure`, `identify`, `span`, `log` | `analytics`               | `drop`      |
| `replay`                                       | `analytics` and `replay`  | `drop`      |
| `marketing`                                    | `marketing` and not `gpc` | `drop`      |
| any other kind                                 | (not known)               | `drop`      |

The result is `full` when the record has what it needs. Else it is the value in the last column.

### 3.2 The cookieless mode

Before a choice, and when `analytics` is refused, the SDK is in the cookieless mode:

- It MUST NOT store an ID (no cookie, no `localStorage`, no `sessionStorage`).
- An `anonymous` record goes out with no `anonymous_id`, no actor ID, no session ID and no
  `user.*` attributes. The ingest uses it only for counts of pages, web vitals and errors.
- A `drop` record does not go out.

When the user grants `analytics`, full data starts from that time. The SDK does not send the
records from before the choice again.

### 3.3 Opt-in and opt-out

The rules (section 7) can have `consent: { "mode": "opt-in" | "opt-out", "version": <text>,
"policyUrl": <url> }`. With no `consent` field, the mode is `opt-in`.

`initialConsent(mode, gpc)` gives the state before the user makes a choice:

- `opt-in` (GDPR and UK GDPR): `{ "choice": null, "gpc": gpc }`. Nothing but `necessary` until
  the user grants a category.
- `opt-out` (CCPA and CPRA): `{ "choice": { "analytics": true, "replay": false, "marketing":
not gpc }, "gpc": gpc }`. Analytics goes out until the user refuses it. Replay stays off.
  GPC refuses `marketing` ("do not sell or share").

The SDK keeps the choice of the user with the `version` of the consent settings. The choice is
`necessary` data, so the SDK can keep it before a choice. When the `version` changes, the SDK
asks again: the state goes back to `initialConsent`.

### 3.4 Google Consent Mode v2

`consentMode(state)` maps a state to the four keys of Google Consent Mode v2, for
`gtag("consent", "update", ...)`. Each value is `granted` or `denied`:

| Key                  | `granted` when                                  |
| -------------------- | ----------------------------------------------- |
| `ad_personalization` | `consentDecision(state, "marketing")` is `full` |
| `ad_storage`         | `consentDecision(state, "marketing")` is `full` |
| `ad_user_data`       | `consentDecision(state, "marketing")` is `full` |
| `analytics_storage`  | `analytics` is `true` in the choice             |

The keys are in this order (code unit order).

## 4. Redaction

Redaction removes personal data and secrets from attributes before they leave the process. The
SDKs apply the rules. The OTel Collector applies the same rules again (Phase 20).

### 4.1 Rules

The rules are part of the Observe rules object (section 7):

```json
{
  "salt": "a-project-salt",
  "redact": [
    { "id": "secrets", "keys": ["password", "token", "authorization"], "action": "drop" },
    { "id": "people", "detect": ["email", "phone"], "action": "hash" },
    { "id": "orders", "pattern": "ORD-[0-9]{6}", "action": "mask" }
  ]
}
```

Each rule has an `id`, an `action`, and one of these three matchers:

- `keys`: a key denylist (an array of strings).
- `detect`: an array of value detector names (section 4.3).
- `pattern`: a custom regular expression (section 4.4).

The actions are:

| Action | On a key rule                    | On a value rule (`detect`, `pattern`)  |
| ------ | -------------------------------- | -------------------------------------- |
| `drop` | Remove the attribute.            | Remove the attribute that has a match. |
| `mask` | Replace the value with the mask. | Replace each match with the mask.      |
| `hash` | Replace the value with its hash. | Replace each match with its hash.      |

The mask is the string `[REDACTED]`.

### 4.2 The hash

`hash(text)` is the lowercase hex (all 64 characters) of
`HMAC-SHA256(key = UTF-8(salt), message = UTF-8(text))`.

This is the `hmac-sha256` hash function of the OTel Collector contrib `redaction` processor,
with the salt as its `hmac_key`. Thus the Collector (Phase 20) can apply the same rule. OTTL
has no HMAC function, so the Collector cannot use a `transform` statement for a hash.

- For a key rule, `text` is the value when the value is a string. Else it is the canonical JSON of
  the value (SPEC section 8), so `1.0` and `1` give the same hash in each language.
- For a value rule, `text` is the matched text.
- A rule set with a `hash` rule MUST have a `salt`. A core refuses to apply it with no salt.

The same value gives the same hash in each SDK, so joins on a hashed value still work.

**The salt is not a secret.** The client payload sends it to the browser. A hash with a known
salt stops a casual read, but an attacker with a list of candidate values can find the value. Use
`drop` or `mask` for data that must not come back.

### 4.3 Value detectors

A detector is a regular expression. Each pattern below is exact. It uses only ASCII character
classes, so `[0-9]` and not `\d`, and no `\b`. These have the same meaning in JavaScript (with
the `u` flag), Ruby and Python.

| Name      | Pattern                                                                  |
| --------- | ------------------------------------------------------------------------ |
| `email`   | `[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}`      |
| `jwt`     | `(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*` |
| `api_key` | see below                                                                |
| `card`    | `(?<![0-9])[0-9](?:[ -]?[0-9]){12,18}(?![0-9])`, and the Luhn check      |
| `ipv6`    | see below                                                                |
| `ipv4`    | see below                                                                |
| `phone`   | see below                                                                |

`api_key` finds key shapes with a known prefix (Stripe, GitHub, AWS, Slack, Google, OpenAI and
Anthropic):

```
(?<![A-Za-z0-9_-])(?:(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|sk-[A-Za-z0-9_-]{20,})(?![A-Za-z0-9_-])
```

`card` finds 13 to 19 digits, with an optional space or `-` between digits. A match counts only
when its digits (with the spaces and `-` removed) pass the Luhn check.

`ipv6` finds the full form and the forms with `::`. The address must start with a hex group.

```
(?<![0-9A-Za-z:])(?:(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,7}:|(?:[0-9A-Fa-f]{1,4}:){1,6}:[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,5}(?::[0-9A-Fa-f]{1,4}){1,2}|(?:[0-9A-Fa-f]{1,4}:){1,4}(?::[0-9A-Fa-f]{1,4}){1,3}|(?:[0-9A-Fa-f]{1,4}:){1,3}(?::[0-9A-Fa-f]{1,4}){1,4}|(?:[0-9A-Fa-f]{1,4}:){1,2}(?::[0-9A-Fa-f]{1,4}){1,5}|[0-9A-Fa-f]{1,4}:(?::[0-9A-Fa-f]{1,4}){1,6})(?![0-9A-Za-z:])
```

shortcut: `ipv6` does not find an address that starts with `::` (such as `::1`), a zone (`%eth0`)
or an embedded IPv4 address. A pattern for these also finds `::` in code names such as
`Foo::Bar`. Upgrade when a user reports a miss.

`ipv4` finds four numbers from 0 to 255:

```
(?<![0-9.])(?:(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(?![0-9]|\.[0-9])
```

`phone` finds a number with separators, or `+` and 7 to 15 digits:

```
(?<![0-9A-Za-z+])(?:(?:\+[0-9]{1,3}[ .-]?)?(?:\([0-9]{1,4}\)[ .-]?|[0-9]{1,4}[ .-])[0-9]{2,4}[ .-][0-9]{3,4}|\+[0-9]{7,15})(?![0-9A-Za-z])
```

The detectors are heuristics. They can miss a value, and they can find a value that is not
personal data. Use a key rule when the key is known.

### 4.4 Custom patterns

A `pattern` MUST use only this portable subset, so that it has the same meaning in each language:

- Literal characters. `\` only before one of these characters: `\ . * + ? ( ) [ ] { } | / ^ $`.
  JavaScript with the `u` flag refuses other escapes, for example `\-` outside a class.
- Character classes with explicit ranges (`[A-Z0-9_]`, `[^,]`). In a class, `\n`, `\r`, `\t`
  and `\-` are also permitted.
- The quantifiers `*`, `+`, `?`, `{m}`, `{m,}`, `{m,n}`, and their lazy forms with `?`.
- Groups `(...)` and `(?:...)`, and alternation `|`.

A pattern MUST NOT use `.`. JavaScript `.` does not match `\r`, U+2028 and U+2029, but Ruby and
Python `.` do. Use a class such as `[^\n]`. A pattern MUST NOT use anchors (`^`, `$`),
lookaround, back references, named groups, inline flags or the classes `\d`, `\w`, `\s` and
`\b`. A pattern MUST NOT match the empty string. The result of a pattern outside the subset is not
defined. The dashboard form refuses it (Phase 21).

### 4.5 How redaction works

`redact(attributes, rules)` returns a new object. It does not change its input. The input is a
JSON object, for example the attributes of a span, a log record or an event.

To redact an object, process each key in order:

1. Find the first key rule (in the order of `redact`) with an entry that matches the key. An
   entry matches when the key, in ASCII lowercase, is equal to the entry in ASCII lowercase, or
   ends with `.` and that entry. Thus `password` matches `Password` and `user.password`, but not
   `password_hint`. OTel attribute keys are flat and use `.`, so this matters.
2. If a key rule matches, apply its action to the whole value (any JSON type), and do not look
   inside the value.
3. Else, redact the value:
   - An object: redact it with these same steps.
   - An array: redact each item. Remove the items that a `drop` removes.
   - A string: apply the value rules (below). If a `drop` removes the string, remove the key.
   - A number, a boolean or `null`: keep it. Value rules apply only to strings.

To apply the value rules to a string, take the value rules in the order of `redact`. For each
rule, take its detectors in the order of the table in section 4.3 (not the order of `detect`), or
its one `pattern`. For each detector or pattern:

1. Find all matches in the current string, from left to right, with no overlap. Each match
   starts after the end of the match before it. For `card`, keep only the matches that pass the
   Luhn check.
2. If there is no match, go to the next detector.
3. `drop`: remove the string. Stop.
4. `mask` or `hash`: replace each match with the mask or with the hash of the matched text. The
   next detector sees the new string.

Because of this order, a card number is found as a card before the phone detector sees it, and an
IPv4 address is not found as a phone number.

The root object is never removed. Keys are not redacted, only values.

## 5. Replay masks

Session replay (Phase 29) masks all text and all input values by default. The Observe rules
object (section 7) has an `unmask` list of selectors. An element that matches a selector, or has
the attribute `data-benchdog-unmask`, shows its text and its input values, and so do the elements
in it.

```json
{ "unmask": ["[data-test-price]", "#cart-total", "nav.main"] }
```

### 5.1 Selectors

An unmask selector is one compound CSS selector, with no combinators. It is an optional tag name,
and then zero or more of these parts, with at least one part or a tag name in all:

- `#id`: the `id` attribute is equal to `id`.
- `.name`: the `class` attribute, split on ASCII white space, has `name`.
- `[attr]`: the element has the attribute.
- `[attr="value"]`: the attribute is equal to `value`. Only double quotes.

A tag name compares in ASCII lowercase. An `id`, a class name and an attribute name match
`[A-Za-z0-9_-]+`, and an attribute name can also have `:` and `.`. A selector outside this
subset matches no element. The dashboard form refuses it. Harnessed selectors (`[data-test-*]`)
are in the subset.

### 5.2 Masked or shown

`replayMasked(unmask, path)` returns `true` when the text and the value of an element must be
masked. `path` is the list of elements from the root to the element. Each element is
`{ "tag": <name>, "attrs": { <name>: <value> } }`.

1. If the element is an `input` with `type` `password` (ASCII lowercase), return `true`. If it
   has an `autocomplete` attribute that starts with `cc-`, return `true`. These always stay
   masked.
2. Look at the elements from the element up to the root. For each one:
   - If it has the attribute `data-benchdog-mask`, return `true`.
   - If it has the attribute `data-benchdog-unmask`, or it matches a selector in `unmask`,
     return `false`.
3. Return `true`.

Thus the nearest marked element wins, and `data-benchdog-mask` masks a part of an unmasked
element again.

### 5.3 Capture rules

A replay can also record the console, the network requests and the frustration signals of the
page (section 8.2). The Observe rules object has a `capture` part that limits this capture.
Only the browser SDK captures, so only the TypeScript core runs the vectors of this section.

```json
{
  "capture": {
    "console": ["log", "info", "warn", "error"],
    "networkAllow": ["https://shop.example/orders", "https://api.example/v1/*/items"],
    "headers": ["content-type", "x-request-id"],
    "bodies": true
  }
}
```

- `console` is the list of console levels to record: `debug`, `log`, `info`, `warn` and
  `error`. Default: `log`, `info`, `warn` and `error`. An empty list records no console.
- `networkAllow` is the network allow list: URL patterns. Default: empty.
- `headers` is the list of header names to record for a URL on the allow list. Default: empty.
- `bodies` is `true` to record the request and response bodies of a URL on the allow list.
  Default: `false`.

The SDK records a summary of each request (the method, the URL, the status, the times, the
sizes and the trace ids) for all URLs. It records headers and bodies only for a URL on the
allow list. All capture runs only with replay consent and a sample hit.

`captureRules(capture)` gives the rules with each default filled in. It puts the levels in the
order of the list above. It makes each header name ASCII lowercase, keeps each name one time,
and removes each denied header.

**Denied headers.** The SDK never records these headers, even when a payload of an old server
lists them: `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `x-api-key`,
`x-csrf-token`, `x-xsrf-token`, `forwarded`, `x-forwarded-for` and `x-real-ip`. The server
refuses rules that list one of them. `captureHeaders(capture, headers)` gives the headers to
record: the names in the list, in ASCII lowercase, sorted in UTF-16 code unit order.

**URL patterns.** A pattern is an absolute URL with the scheme `http` or `https`, a host of
`[A-Za-z0-9.-]+` with an optional `:port`, and an optional path. It has no query, no fragment
and no white space. A path segment is a `*`, or a non-empty text with no `*`. The server and
the dashboard form refuse another pattern (`urlPatternValid`).

`networkAllowed(patterns, url)` is `true` when one valid pattern matches the URL:

1. Remove the query and the fragment of the URL.
2. The scheme and the host (with the port) compare in ASCII lowercase, and must be equal.
3. Split each path on `/`, and remove the empty segment after a final `/`. The pattern
   segments must match the first segments of the URL. A `*` matches one segment. Another
   segment must be equal, with case.

Thus `https://shop.example/orders` allows `/orders` and `/orders/42`, but not `/orders-old`.
A pattern with no path allows each path of its origin.

**Limits.** The SDK applies these limits before the chunk leaves the page:

| Limit                                 | Value   |
| ------------------------------------- | ------- |
| Code points of one console argument   | 5,000   |
| Depth of an object in a console value | 4       |
| Keys of one object in a console value | 50      |
| Console records of one page load      | 1,000   |
| Code points of one body               | 150,000 |

`cutText(text, max)` keeps a text of `max` code points or fewer. It cuts a longer text after
`max` code points, and adds `… (cut)`. After 1,000 console records, the SDK sends no more
console records, and sends one `console-dropped` event with the count at the end.

The SDK redacts each console argument, each URL query, each header value and each body with
the redaction rules (section 4) before the chunk leaves the page. The Collector redacts again.

**Sample.** `replaySampled(sessionId, rate)` is `true` when `bucket(sessionId)` (SPEC section
7.1) is less than `round(rate × 100000)`. Thus each page load and each tab of one session gets
the same decision, with no storage.

## 6. Issue fingerprints

The server groups error events into issues (Phase 27). Two events with the same fingerprint are
in the same issue.

The input is a structured error. The SDKs parse stack traces in their own language, and the
server applies source maps, before the fingerprint step.

```json
{
  "type": "TypeError",
  "message": "Cannot read properties of undefined (reading 'id')",
  "frames": [
    {
      "function": "renderCart",
      "file": "https://shop.example/assets/app-3f9a2c1d.js",
      "inApp": true
    },
    { "function": "flush", "module": "rsvp", "inApp": false }
  ]
}
```

- `frames` starts with the frame that threw (the innermost frame). A Python traceback starts with
  the outermost frame, so the Python SDK reverses it.
- A frame has `function`, and `module` or `file`. `inApp` is `false` when it is not there.
- Line and column numbers are not part of the fingerprint, because they change with each
  release.

`fingerprintText(error)` makes the text, and `fingerprint(error)` is the lowercase hex SHA-256 of
its UTF-8 bytes.

1. Take the frames with `inApp: true`. If there are none, take all frames. Keep the first 5.
2. The first line of the text is `type`, or `Error` when there is no `type`.
3. If there are frames, add one line for each frame: `<where>|<function>`. `<where>` is `module`.
   With no `module`, it is the normal form of `file` (below). With neither, it is `?`. With no
   `function`, `<function>` is `?`.
4. If there are no frames, add one line: the normal form of `message` (below), or an empty line
   when there is no `message`.
5. Join the lines with `\n`. Do not add a `\n` after the last line.

The normal form of a file:

1. Remove the first `?` or `#` and all text after it.
2. Remove a scheme and a host at the start (`https://shop.example`). Thus each origin gives the
   same file.
3. Remove a content hash: a `.` or `-`, and 8 or more lowercase hex digits, right before the last
   extension (`app-3f9a2c1d.js` becomes `app.js`).

The normal form of a message: replace each UUID
(`[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}`) with `<uuid>`.
Then replace each run of 8 or more lowercase hex digits with `<hex>`. Then replace each run of
digits with `<n>`.

A backend SDK sends the frames of an exception in `benchdog.frames` (section 11.3), with the
file relative to the project root, so each deploy of a release gives the same fingerprint.

shortcut: an SDK cannot set its own fingerprint yet. Upgrade when a user asks to group by hand.

## 7. The Observe rules in the client payload

The client payload (SPEC section 9) has an optional field `rules`, the Observe rules object.
`schema/observe-rules.schema.json` is its JSON Schema.

```json
{
  "environment": "production",
  "generatedAt": "2026-12-01T12:00:00Z",
  "flags": { "new-checkout": { "value": true, "variation": "on" } },
  "rules": {
    "salt": "a-project-salt",
    "redact": [{ "id": "secrets", "keys": ["password"], "action": "drop" }],
    "unmask": ["[data-test-price]"]
  }
}
```

- `salt` and `redact` are the redaction rules (section 4).
- `unmask` is the replay unmask list (section 5).
- `consent` is the consent mode and version (section 3.3).
- `capture` is what a session replay records besides the DOM (section 5.3).

A host gives the rules to the payload function as an option. When it gives none, the payload has
no `rules` field, so an older client sees no change. The rules are the same for all actors.

## 8. Event records

`track(name, properties)` in each SDK sends one OTLP log record (OTLP/HTTP JSON). The record has
the event name, the time and the properties. The Collector sends a record with an event name to
the events table. `eventRecord(event)` makes the record. The input is:

```json
{
  "name": "checkout.completed",
  "properties": { "order_id": "o-1", "total": 10.5 },
  "time": "2026-12-03T10:00:00.250Z",
  "actor": "user:42",
  "anonymousId": null,
  "session": "s-1"
}
```

`actor`, `anonymousId` and `session` can be `null`. The output is:

```json
{
  "timeUnixNano": "1796292000250000000",
  "eventName": "checkout.completed",
  "attributes": [
    { "key": "order_id", "value": { "stringValue": "o-1" } },
    { "key": "session.id", "value": { "stringValue": "s-1" } },
    { "key": "total", "value": { "doubleValue": 10.5 } },
    { "key": "user.id", "value": { "stringValue": "user:42" } }
  ]
}
```

1. `timeUnixNano` is the time in nanoseconds since the Unix epoch, as a decimal string. `time` is
   ISO 8601 in UTC with milliseconds at most, so the last 6 digits are `0`.
2. Start with the properties. Then set the identity attributes: `user.id` to `actor`,
   `benchdog.anonymous_id` to `anonymousId`, and `session.id` to `session`, when the value is not
   `null`. An identity attribute replaces a property with the same key.
3. Sort the attributes by key, in UTF-16 code unit order.
4. Encode each value as an OTLP `AnyValue`:
   - a string: `{ "stringValue": s }`.
   - a boolean: `{ "boolValue": b }`.
   - a number with no fraction part, from -(2^53 - 1) to 2^53 - 1: `{ "intValue": "<decimal>" }`.
     Thus `1.0` is `{ "intValue": "1" }`, as in section 1.1.
   - another number: `{ "doubleValue": n }`.
   - `null`: `{}` (an empty value).
   - an array: `{ "arrayValue": { "values": [...] } }`, with each item encoded.
   - an object: `{ "kvlistValue": { "values": [...] } }`, with the keys sorted as in step 3.

The SDK checks the event against the events file before it makes the record, when it has the
file. It redacts the properties (section 4) before step 2, so the identity attributes are not
redacted. Consent (section 3) decides if the record goes out at all.

### 8.1 Rejects at the ingest

An app with no Benchdog SDK can send event records too. So the Collector checks each record that
has an event name against the events file of the environment. A record that fails goes to a
rejects table, with the reason `<code> <path>`, for example `REQUIRED /total`. The dashboard
counts the rejects.

shortcut: the Collector checks only the top level: the event name, and `required`, `type` and
`enum` of each property. It does not check `additionalProperties`, or inside objects and arrays,
because OTTL cannot walk a map. A `null` value passes the `type` check. The SDKs check all of
section 1. Upgrade when OTTL can walk a map.

### 8.2 Benchdog replay events

A replay chunk is a log record with the event name `benchdog.replay`. Its body is a JSON array
of rrweb events. The SDK writes its own events into that stream as rrweb custom events (type
`5`) with the tag `benchdog`:

```json
{
  "type": 5,
  "timestamp": 1764861627400,
  "data": {
    "tag": "benchdog",
    "payload": { "kind": "error", "type": "CardError", "message": "Your card was declined." }
  }
}
```

`timestamp` is in ms since the Unix epoch, from the clock of the page. The `kind` of the
payload gives its other fields:

| `kind`            | Fields                                                                                                                                                                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `meta`            | `sessionId`, `pageLoad` (1 for the first page load of the session), `userAgent`, and optionally `release`, `viewport` (`width`, `height`) and `platformVersion` (the OS version of the client hints)                                                                 |
| `request`         | `method`, `url`, `status` (0 with no answer), `start` (ms since the epoch), `duration` (ms), `requestSize`, `responseSize`, `initiator`, `detail`, and optionally `traceId`, `spanId`, `noTrace`, `requestHeaders`, `responseHeaders`, `requestBody`, `responseBody` |
| `navigation`      | `url`, and optionally `route` (the name of an Ember route)                                                                                                                                                                                                           |
| `interaction`     | `action` (`click` or `submit`), `selector`, `traceId`, `spanId`: the root span of the trace that the action started                                                                                                                                                  |
| `state`           | `machine`, `from`, `to`, and optionally `event`: a Switchyard state change                                                                                                                                                                                           |
| `flag`            | `key`, `value`, and optionally `variation` and `experiment`                                                                                                                                                                                                          |
| `error`           | `type`, `message`, and optionally `traceId` and `spanId`                                                                                                                                                                                                             |
| `signal`          | `signal` (`rage`, `dead` or `error`), `selector`, `count` (section 8.3), and optionally `time` (the first click, in ms since the epoch)                                                                                                                              |
| `visibility`      | `hidden`: `true` when the tab goes hidden, `false` when it shows again                                                                                                                                                                                               |
| `console-dropped` | `count`: the console records that the limit of section 5.3 stopped                                                                                                                                                                                                   |
| `stop`            | `reason`: `consent` when the user took back replay consent, else `stop`                                                                                                                                                                                              |

- The `initiator` of a request is `fetch`, `xhr`, `document`, `script`, `css`, `img` or
  `other`. The `fetch` and `xhr` requests have `traceId` and `spanId`. The others come from
  Resource Timing.
- The `document` request is the navigation entry of the page. When its `serverTiming` has an
  entry `traceparent` with a valid W3C `traceparent` as its `description`, the request has
  that `traceId`, and the server span as its `spanId`. An id of only zeros is not valid. Else
  the request has `noTrace`: `the server sent no Server-Timing`. The dashboard shows
  `No trace: <noTrace>`. The page load span of the SDK has the same trace, with the server
  span as its parent. A cross-origin document with no `Timing-Allow-Origin` has an empty
  `serverTiming`.
- `detail` is `recorded` when the URL is on the network allow list (section 5.3), else
  `not-allowed`. Only a `recorded` request can have headers and bodies. A body that is a
  stream, a `Blob` or `FormData` is the text `[<type> <size> bytes]`.
- The SDK does not record its own requests to the Collector.
- When the user takes back replay consent, the SDK drops the events that it did not send. Then
  it sends one last chunk with only the `stop` event (`reason` `consent`), with the replay id
  and no person ids, and stops.
- A failed request has the status `0`, or `400` or more.
- The rrweb console plugin writes the console records as rrweb plugin events (type `6`) with
  the plugin name `rrweb/console@1`.

**Chunk summary.** `replayChunkSummary(events)` counts the events of one chunk:

- `errors`: the `error` events.
- `failedRequests`: the `request` events of a failed request.
- `rageClicks` and `deadClicks`: the `signal` events with `rage` and `dead`.
- `consoleErrors`: the console records with the level `error`.
- `activeMs`: the sum of the gaps between user input events (rrweb type `3` with the source
  `1`, `2`, `3`, `5`, `6` or `12`) in time order, where a gap is 10,000 ms or less.

The SDK puts the counts on the chunk record as the attributes `benchdog.replay.errors`,
`benchdog.replay.failed_requests`, `benchdog.replay.rage_clicks`,
`benchdog.replay.dead_clicks`, `benchdog.replay.console_errors` and
`benchdog.replay.active_ms`. Each chunk also has `session.id`, `benchdog.replay.page` (the page
load number), `benchdog.replay.bytes` (the UTF-8 bytes of the body) and
`benchdog.replay.console_dropped`. The first chunk has `benchdog.replay.url` (the URL of the
page) and `user_agent.original`. The store adds the counts of the chunks of a replay, so the
replay list filters with no read of the chunk bodies.

### 8.3 Frustration signals

The SDK detects three signals while it records. The input of
`frustrationSignals(inputs, end)` is a list in time order of clicks (`time`, `selector`,
`control`, `ignored`), changes (a DOM mutation, a scroll or a navigation) and errors. `end` is
the time of the end of the record. All times are in ms.

- `control` is `true` for `a`, `button`, `input[type=submit]`, `input[type=button]` and
  `[role=button]`.
- `ignored` is `true` when the element or a parent has `data-benchdog-ignore-clicks`. An
  ignored click gives no signal and does not break a run.

1. **Rage click.** Take the clicks in order. A run starts at a click, and has each next click
   on the same selector with a time of 2,000 ms or less after the first click of the run. A run
   of 5 clicks or more is one rage click with `count` of the run and the time of its first
   click. The next run starts after it. A run of fewer clicks moves the start one click on.
2. **Dead click.** A click on a control that is not in a rage click, with `end` 7,000 ms or
   more after it, and no change from its time to 7,000 ms after it.
3. **Error click.** A click with an error from its time to 1,000 ms after it.

The result is sorted by time, then by signal name in UTF-16 code unit order. A dead click and
an error click have the `count` 1.

### 8.4 The browser of an error record

Added in 0.7. The browser SDK adds the browser of the page to each error record.
`browserAttributes(userAgent)` makes the attributes from `navigator.userAgent`:

1. Find the browser. Try these patterns in this order, and use the first that matches. The first
   group is the major version.

   - `Edge`: `/Edg(?:e|A|iOS)?\/(\d+)/`
   - `Opera`: `/OPR\/(\d+)/`
   - `Firefox`: `/(?:Firefox|FxiOS)\/(\d+)/`
   - `Chrome`: `/(?:Chrome|CriOS)\/(\d+)/`
   - `Safari`: `/Version\/(\d+)[.\d]* (?:Mobile\/\S+ )?Safari\//`

2. When a pattern matches, the result has `user_agent.name` (the browser) and
   `user_agent.version` (the major version), for example
   `{ "user_agent.name": "Safari", "user_agent.version": "18" }`. Else the result is `{}`.

The record MUST NOT have `user_agent.original` or another part of the user agent: the name and
the major version only. The attributes go out with the record, under the same consent decision
(section 3). A record from before 0.7 has no browser. A server shows it as no browser, and does
not count it in the browser shares of an issue.

## 9. Vectors

Each core MUST pass every file in `vectors/observe/`:

- `events.json`: an events file and cases of `validateEvent`.
- `exposure.json`: lists of evaluations and the result of `shouldExpose` for each one, with a new
  `seen` set for each case.
- `consent.json`: consent states, kinds and decisions.
- `redact.json`: rules, attributes and the redacted attributes.
- `replay.json`: unmask lists, element paths and the result of `replayMasked`.
- `fingerprint.json`: errors, their fingerprint texts and their fingerprints.
- `payload.json`: a flag set, a context, the rules, and the expected client payload.
- `track.json`: events and the expected event records (section 8).
- `consent-mode.json`: `initial` has modes, GPC and the result of `initialConsent`; `cases` has
  states and the result of `consentMode` (sections 3.3 and 3.4).
- `code.json`: calls of the functions of section 11, in the same form as `capture.json`. All
  three cores run it.
- `user-agent.json`: user agents and the result of `browserAttributes` (section 8.4). Only the
  TypeScript core runs this file, because only the browser SDK reads a user agent. The Ruby
  and Python cores change only `OBSERVE_VERSION` for 0.7.
- `capture.json`: calls of the capture functions of sections 5.3, 8.2 and 8.3. Each case gives
  the function name `fn`, the arguments `args` (a JSON `null` is no value) and `expect`. Only
  the TypeScript core runs this file, because only the browser SDK captures.

The files in `vectors/stats/` are for section 10. Only the TypeScript server runs them.

The hashes in `redact.json` and `fingerprint.json` come from Python's `hmac` and `hashlib`
modules in `tools/observe-vectors.py`, not from a Benchdog core.

## 10. Experiment statistics

An experiment is a variant flag, a primary metric, guardrail metrics and a minimum effect. The
server computes the results in TypeScript only (`@benchdog-ts/stats`). The SDKs only log the
exposures (section 2) and the events. `tools/stats-vectors.py` writes the vectors in
`vectors/stats/` with Python's `math` module. A result matches when the absolute difference is
at most `1e-9` times `max(1, |expected|)`.

### 10.1 mSPRT

The test is the mixture sequential probability ratio test, for the difference of two means, with
a normal mixture of variance `tau2` over the effect. Its p-value and its interval are valid at
each look, so a team can look at the results each day.

For the control and the treatment: `n` values, the mean `m` and the sample variance `s2` (with
`n - 1`). Then:

- `effect = m_treatment - m_control`
- `variance = s2_treatment / n_treatment + s2_control / n_control`
- `lambda = sqrt(variance / (variance + tau2)) * exp(tau2 * effect^2 / (2 * variance * (variance + tau2)))`
- `p = min(1, 1 / lambda)`
- the interval at level `1 - alpha` is `effect ± sqrt(variance * (variance + tau2) / tau2 * (ln((variance + tau2) / variance) - 2 * ln(alpha)))`

The result is significant when `p < alpha`. The server uses `tau2 = minimumEffect^2`, so the test
has most power near the minimum effect that the team cares about.

shortcut: the server gives the p-value of the current look, not the running minimum of all
looks. Thus a p-value can go up after it went down. Upgrade with a stored history of looks.

### 10.2 CUPED

CUPED makes the variance smaller with a value of the same metric from before the exposure (`x`).
For all units of all arms together: `theta = cov(x, y) / var(x)` (sums of products, no `n`), and
each value becomes `y - theta * (x - mean(x))`. When `x` has no variance, `theta` is `0`.

### 10.3 Sample ratio mismatch

`srm(counts, weights)` is Pearson's chi-square test of the exposure counts against the planned
weights, with `k - 1` degrees of freedom. A `p` below `0.001` is a mismatch: the results are not
safe to read, because the assignment or the logging is broken.

## 11. Code origin and code links

Spans, log records and stack frames link to the code that made them, and the code links back to
them. The SDKs record where in the code a span or a record starts. The server keeps the
repository and the commit of each release. The dashboard builds each link in the browser. No
part of Benchdog reads the repository.

### 11.1 The code attributes

An SDK puts the code origin on a span or a log record with the OpenTelemetry attributes:

| Attribute            | Value                                                              |
| -------------------- | ------------------------------------------------------------------ |
| `code.function.name` | The function, for example `PaymentService#charge`                  |
| `code.file.path`     | The file, relative to the project root when the SDK knows the root |
| `code.line.number`   | The line, from 1                                                   |
| `code.column.number` | The column, from 1, when the language gives it                     |

The resource of a service has the release code:

| Attribute                 | Value                           |
| ------------------------- | ------------------------------- |
| `vcs.repository.url.full` | The https URL of the repository |
| `vcs.ref.head.revision`   | The commit: 7 to 40 hex digits  |

`codeOrigin(attributes)` reads the code origin. It returns `null` when there is no file.

1. For each value, use the new name. When the new name is not there, use the old name:
   `code.function`, `code.filepath`, `code.lineno` and `code.column`.
2. A line or a column can be a number or a string of digits (the stores keep attributes as
   text). A value that is not a whole number of 1 or more is not there.
3. The result has `file`, and `function`, `line` and `column` when they are there.

### 11.2 In-app frames

`inApp(file)` is `false` for a file in a library, and `true` for other files. A file is in a
library when it is empty, starts with `node:`, `internal/` or `<`, or has one of these parts:
`/node_modules/`, `/site-packages/`, `/dist-packages/`, `/gems/`, `/vendor/bundle/`,
`/lib/ruby/` or `/lib/python3`. A path that starts with one of these parts without the first
`/` (`node_modules/x.js`) is in a library too. A library frame gets no host link.

An SDK sets `inApp` on each frame with this rule. The code origin is the first in-app frame of
the stack, under the frames of the SDK.

### 11.3 The frame list

When a span records an exception, the SDK writes an error log record (section 6 groups it into
an issue). Its attribute `benchdog.frames` is a JSON list of frames, innermost first:

```json
[
  {
    "function": "PaymentService#charge",
    "file": "app/services/payment_service.rb",
    "line": 27,
    "inApp": true,
    "context": { "start": 24, "hit": 27, "lines": ["  def charge", "…"] }
  },
  {
    "function": "call",
    "file": "/usr/lib/ruby/gems/3.3.0/gems/stripe-12/lib/x.rb",
    "line": 9,
    "inApp": false
  }
]
```

`frameList(frames)` makes the list from the frames of the SDK:

1. Keep the first 50 frames.
2. Keep `context` only on the first 5 frames with `inApp: true`. Remove it from the others.
3. Remove `column` and `context` when they have no value.

`contextWindow(lines, hit)` makes the context of a frame from the lines of its file (`lines[0]`
is line 1). It is 3 lines before line `hit`, the line, and 1 line after, in the file. Each line
keeps its first 200 characters. The result is `{ "start", "hit", "lines" }`, where `start` is
the number of the first line. When `hit` is not a line of the file, the result is `null`.

Context lines are source code. The SDK applies the redaction of section 4 to each line before it
sends the record, and an option turns them off.

### 11.4 Paths

`sourcePath(file)` is the normal form of the path of a browser source (from a source map):

1. Remove the first `?` and all text after it.
2. Remove a `webpack://` prefix and the name after it up to the next `/` (`webpack://shop/`).
3. Remove each `./` at the start.

`webpack://shop/./src/checkout.ts` becomes `src/checkout.ts`.

`mapPath(file, pathMaps)` changes a path in telemetry into a path in the repository. A path map
is `{ "from", "to" }`. Use the first map whose `from` is at the start of `file`, and put `to` in
its place. Then remove each `/` at the start. With no map that matches, only remove the `/`.

`/app/app/services/payment_service.rb` with the map `/app/` → `api/` becomes
`api/app/services/payment_service.rb`.

### 11.5 Repository links

`hostLink(repositoryUrl, commit, path, line, hosts)` is the link to a line at a commit, or
`null`. `hosts` maps more host names to a kind (`github`, `gitlab` or `bitbucket`), from the
server config.

1. The URL must be `https:`. Its host, in lowercase, must be `github.com` (kind `github`),
   `gitlab.com` (`gitlab`), `bitbucket.org` (`bitbucket`), or a key of `hosts`. Else the result
   is `null`.
2. The commit must be 7 to 40 hex digits. The link uses it in lowercase.
3. The path must not be empty, and must have no `..` part. Encode each part of the path between
   `/` with the URI component encoding.
4. The base is the URL with no query, no fragment, no `/` at the end and no `.git` at the end.
5. The link is:
   - `github` (and Gitea): `<base>/blob/<commit>/<path>#L<line>`
   - `gitlab`: `<base>/-/blob/<commit>/<path>#L<line>`
   - `bitbucket`: `<base>/src/<commit>/<path>#lines-<line>`

`httpsRemote(remote)` changes a git remote into the https URL of the repository, or `null`:

- `git@<host>:<path>` and `ssh://git@<host>/<path>` become `https://<host>/<path>`.
- An `https://` URL stays.
- Remove `.git` and `/` at the end. Other remotes give `null`.

`releaseCode(env)` reads the release code of a service from the environment variables:

- `repositoryUrl`: `httpsRemote(BENCHDOG_REPOSITORY_URL)`. Else, with `GITHUB_REPOSITORY`,
  `<GITHUB_SERVER_URL or https://github.com>/<GITHUB_REPOSITORY>`. Else `CI_PROJECT_URL`
  (GitLab), when it is https.
- `commit`: the first of `BENCHDOG_COMMIT`, `GITHUB_SHA`, `CI_COMMIT_SHA` and `SOURCE_VERSION`
  that is 7 to 40 hex digits, in lowercase.

The result has only the keys with a value.
