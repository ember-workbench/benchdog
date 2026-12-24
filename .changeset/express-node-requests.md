---
'@benchdog-ts/express': patch
---

A request that is no correct `Request` (a bad host, the path `//`, the method `TRACE`) gives 500 and does not stop a plain Node server. A response body that fails closes the connection and does not stop the server. Each `Set-Cookie` header of a response goes to the client. A body that `express.raw()` read reaches the handler as bytes.
