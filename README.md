# Prototype Test Pipeline

Takes a game prototype from a studio's upload to a market-test verdict. It generates the store listing and ad creatives, gets a person to approve them, launches a small capped paid test, and calls pass, fail or inconclusive on cost per install and day-1 retention.

I built the production version for a mobile games publisher, where it turns a prototype into a verdict with people only approving assets and reading the result. This repo is a clean-room rewrite of its design, with fakes for the ad network, the store and the media rendering, and placeholder thresholds. No code, data, assets or gates from the original are included.

```bash
npm run demo   # one prototype from intake to PASS, with a rejected asset on the way
npm test       # no dependencies to install (Node 20+)
```

## The flow

```mermaid
stateDiagram-v2
  [*] --> intake
  intake --> context: files verified in storage
  context --> generating: reference brief written
  generating --> review: every asset job done
  review --> generating: an asset rejected
  review --> approved: every asset approved
  approved --> publishing
  publishing --> live: store listing live
  live --> measuring: capped test launched
  measuring --> done: pass, fail or inconclusive
  generating --> blocked: AI budget used up
  live --> blocked: launch prerequisite missing
  generating --> failed: a job ran out of attempts
  blocked --> generating: resume
  failed --> generating: resume
```

Any state can also go to `retired`. `blocked` and `failed` remember where they came from and resume there.

## What it shows

| Piece | Pattern | Where |
|---|---|---|
| Intake | Field and id checks, upload kind and size rules, an SDK checklist gate. Submit verifies which files really landed in storage, because uploads go straight from the browser. Prototype ids live in their own namespace, so a prototype can never collide with a live game. | [`intake.js`](src/intake.js), [`model.js`](src/model.js) |
| State machine | Pure `canTransition`, each move in a transaction on a small state node, an audit log entry per move, side states that resume | [`model.js`](src/model.js) |
| Job queue | One job per asset type with dependencies, lease-based claims, limited attempts, a sweeper for crashed workers, requeue when the source footage or pitch changes | [`jobs.js`](src/jobs.js) |
| AI cost control | A per-prototype AI budget checked before every job and every regenerate; over budget blocks, it never overspends | [`jobs.js`](src/jobs.js), [`approvals.js`](src/approvals.js) |
| AI output checks | Generated text is checked against the same schema as hand edits; it may never name the reference game it was given as context; bad output retries, then fails visibly | [`generators`](src/generators/index.js) |
| Idempotent media | A retry only renders what is missing; a reviewer's reject renders fresh | [`generators`](src/generators/index.js) |
| Human approval | Each asset type approved or rejected by a person; reject sends it back to generation | [`approvals.js`](src/approvals.js) |
| Safe launch | Kill switch, prerequisites first, spend cap and end date set on the network's own campaign, each step saved before the next so a retry never makes a second campaign or ad | [`launch.js`](src/launch.js) |
| Verdict | Counts summed, rates computed once; D1 only from days old enough; thin samples are inconclusive; a clear result ends the test early and pauses the ads | [`verdict.js`](src/verdict.js) |

In production the context step scrapes the reference store page and has a model write a short brief. The video job cuts several gameplay angles in two aspect ratios with ffmpeg, using an AI index of the footage. The UGC job writes a script, records a synthetic voice-over and adds captions. Publishing goes through the store's developer API, and every step reports to a Slack channel. Here those are stubs, so the pipeline runs anywhere.

## Note

All names, numbers and thresholds here are made up. The gates in [`src/config.js`](src/config.js) show the shape of the pipeline, not values to use.
