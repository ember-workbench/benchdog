# @benchdog-ts/stats

## 0.10.1

No changes in this release.

## 0.10.0

### Patch Changes

- 5bf277b: `srm` and `sampleRatio` do not give `NaN`. With no exposures, the result is no mismatch. An arm with the weight 0 that has exposures is a mismatch.

## 0.9.0

No changes in this release.

## 0.8.0

No changes in this release.

## 0.7.0

No changes in this release.

## 0.6.0

### Minor Changes

- a4200c8: Add experiments (Observe spec 0.4). `@benchdog-ts/stats` is new: the mSPRT with always-valid
  p-values and intervals, CUPED and the sample ratio check. The core logs exposures with
  `createExposureLogger`, and `createBenchdog` and `createClient` take `onEvaluation`. The Observe
  config keeps experiments. The admin API serves `GET /observe/experiments`,
  `PUT /observe/experiments/:key`, `GET /observe/experiments/:key/results` and
  `POST /observe/experiments/check`, which stops an experiment when a guardrail is harmful. The
  Observe stores have `experimentUnits`. The dashboard has the experiment form, the metric builder
  and the results page.

### Patch Changes

- ee78ba6: The homepage and the docs links are now on https://ember-workbench.dev/.
