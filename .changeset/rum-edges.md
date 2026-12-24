---
'@benchdog-ts/rum': patch
---

The RUM core sends a body of 64 KiB or more, for example the first chunk of a replay of a large page. It does not report errors with no end on an `http:` page, where `crypto.subtle` does not exist. `fetch` rejects for a bad URL or header, and does not throw. A relative URL has the path that the browser requests in a page. An XHR that sends two times ends each span one time. The replay sends the events that wait for the redaction after `stop()`, and waits 5 s or less for a response body.
