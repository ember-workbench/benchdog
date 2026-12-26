---
'@benchdog-ts/stats': patch
---

`srm` and `sampleRatio` do not give `NaN`. With no exposures, the result is no mismatch. An arm with the weight 0 that has exposures is a mismatch.
