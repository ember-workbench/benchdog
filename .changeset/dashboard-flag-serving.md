---
'@benchdog-ts/dashboard': minor
---

The page of a flag has one control for who gets the flag: Off, Targeted or Everyone. It replaces the switch in the header, "On for everyone" and the Kill switch button. Off is the kill switch: it asks for a reason, writes the reason in the audit log and does not wait for the save. In a protected environment, "Send for approval" asks a second person in place of the kill switch. The control says who gets the flag in plain words, and the page has two lines of tabs on a phone.
